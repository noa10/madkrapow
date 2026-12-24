import 'dart:async';
import 'dart:io';

import 'printer_settings.dart';

/// Minimal socket surface used by [EscPosPrinter].
///
/// Tests inject a fake implementation so printing can be verified without a
/// real network connection.
abstract class PrintSocket {
  void add(List<int> data);
  Future<void> flush();
  Future<void> close();
}

/// Opens a [PrintSocket] for the printer's host and port.
typedef PrintSocketConnector =
    Future<PrintSocket> Function(String host, int port, {Duration? timeout});

/// Thrown when the printer cannot be reached, so the UI can offer the system
/// print dialog as a fallback.
class PrinterUnreachableException implements Exception {
  const PrinterUnreachableException(this.message, {this.mayHavePrinted = true});

  final String message;

  /// Whether bytes were already handed to the printer connection before the
  /// failure. When false, nothing reached the printer and the job can be
  /// retried automatically without risking a duplicate receipt.
  final bool mayHavePrinted;

  @override
  String toString() => message;
}

class _IoPrintSocket implements PrintSocket {
  _IoPrintSocket(this._socket);

  final Socket _socket;

  @override
  void add(List<int> data) => _socket.add(data);

  @override
  Future<void> flush() => _socket.flush();

  @override
  Future<void> close() async {
    // Close gracefully so the printer receives every buffered byte before the
    // connection goes away; destroy() can discard them.
    try {
      await _socket.close().timeout(const Duration(seconds: 2));
    } catch (_) {
      _socket.destroy();
    }
  }
}

Future<PrintSocket> _connectTcp(
  String host,
  int port, {
  Duration? timeout,
}) async {
  final socket = await Socket.connect(host, port, timeout: timeout);
  return _IoPrintSocket(socket);
}

/// Sends raw ESC/POS bytes to a thermal printer over TCP.
class EscPosPrinter {
  EscPosPrinter({
    PrintSocketConnector? connect,
    this.connectTimeout = const Duration(seconds: 5),
    this.overallTimeout = const Duration(seconds: 15),
  }) : _connect = connect ?? _connectTcp;

  final PrintSocketConnector _connect;
  final Duration connectTimeout;

  /// Upper bound on the whole send, so the UI never waits forever.
  final Duration overallTimeout;

  Future<void> printBytes(PrinterSettings settings, List<int> bytes) async {
    // Set as soon as the TCP connection is open: from then on bytes may reach
    // the printer even if the write, flush or close fails.
    var mayHavePrinted = false;
    // Once the overall timeout fires, a connection that completes afterwards
    // must be closed without writing, or the retry would print a second copy.
    var expired = false;
    try {
      await _send(
        settings,
        bytes,
        onConnected: () {
          if (!expired) mayHavePrinted = true;
        },
        isExpired: () => expired,
      ).timeout(
        overallTimeout,
        onTimeout: () {
          expired = true;
          throw TimeoutException('print timed out', overallTimeout);
        },
      );
    } on TimeoutException {
      throw PrinterUnreachableException(
        mayHavePrinted
            ? 'The printer did not respond in time. The receipt may still print — '
                  'check the printer before retrying.'
            : 'Could not reach the printer in time. Check that it is powered on '
                  'and on the same network.',
        mayHavePrinted: mayHavePrinted,
      );
    } on SocketException {
      throw PrinterUnreachableException(
        mayHavePrinted
            ? 'The connection to the printer dropped while sending. The receipt '
                  'may still print — check the printer before retrying.'
            : 'Could not reach the printer. Check that it is powered on and on '
                  'the same network.',
        mayHavePrinted: mayHavePrinted,
      );
    }
  }

  Future<void> _send(
    PrinterSettings settings,
    List<int> bytes, {
    required void Function() onConnected,
    required bool Function() isExpired,
  }) async {
    PrintSocket? socket;
    try {
      socket = await _connect(
        settings.host,
        settings.port,
        timeout: connectTimeout,
      );
      // The caller already gave up waiting: drop this late connection instead
      // of printing behind its back. The finally block closes it.
      if (isExpired()) return;
      onConnected();
      socket.add(bytes);
      await socket.flush();
    } finally {
      final opened = socket;
      if (opened != null) {
        try {
          await opened.close();
        } catch (_) {
          // Closing is best-effort; the send result is already decided.
        }
      }
    }
  }
}
