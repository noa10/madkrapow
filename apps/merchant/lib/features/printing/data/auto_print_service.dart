import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../../../core/utils/auth_exceptions.dart';
import '../../orders/data/merchant_api_client.dart';
import 'escpos_printer.dart';
import 'printer_settings.dart';

/// How long to wait for the server to hand out pending jobs before giving up,
/// so a slow network never leaves a claim hanging.
const _claimTimeout = Duration(seconds: 30);

/// Claims print jobs the server has not handed to another device yet and
/// forwards their already-rendered ESC/POS bytes to the local printer.
///
/// The server leases each job to this device for 60 seconds. A job is only
/// marked printed after [MerchantApiClient] acknowledges it, so a printer
/// failure leaves it retryable on the server instead of losing it.
///
/// [printPendingJobs] never throws — a printing problem must not break the
/// order list it is fired from.
class AutoPrintService {
  AutoPrintService({
    required MerchantApiClient api,
    required EscPosPrinter printer,
    required PrinterSettings Function() settings,
  }) : _api = api,
       _printer = printer,
       _settings = settings;

  final MerchantApiClient _api;
  final EscPosPrinter _printer;

  /// Read on every call so a printer address changed in settings applies
  /// immediately, without rebuilding the service.
  final PrinterSettings Function() _settings;

  /// Two realtime events can land together; only the first claim runs and the
  /// second returns immediately, so jobs are never claimed twice in a burst.
  bool _claimInFlight = false;

  static final _uuidPattern = RegExp(
    r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
    caseSensitive: false,
  );

  /// Claims the server's pending jobs and prints each one verbatim.
  ///
  /// Returns the number of jobs printed. Stops at the first printer failure
  /// and reports how many were printed before it; the failed job is acked so
  /// the server can schedule a retry.
  Future<int> printPendingJobs() async {
    if (_claimInFlight) return 0;

    final settings = _settings();
    if (!settings.isConfigured) return 0;

    _claimInFlight = true;
    try {
      final Map<String, dynamic> response;
      try {
        response = await _api
            .post('/print/jobs/claim-staff')
            .timeout(_claimTimeout);
      } on AuthRequiredException {
        // The session expired mid-shift; the order screens handle sign-in.
        return 0;
      } catch (error) {
        debugPrint('AutoPrint: claim failed — $error');
        return 0;
      }

      final jobs = response['jobs'];
      if (jobs is! List) {
        debugPrint('AutoPrint: claim response has no jobs list');
        return 0;
      }

      var printed = 0;
      for (final job in jobs) {
        final bytes = _decodeJobBytes(job);
        if (bytes == null) {
          debugPrint('AutoPrint: skipping a job without usable bytes');
          continue;
        }
        try {
          await _printer.printBytes(settings, bytes);
        } on PrinterUnreachableException catch (error) {
          debugPrint('AutoPrint: printer unreachable — $error');
          await _ackJob(job, success: false, error: error.toString());
          break;
        } catch (error) {
          debugPrint('AutoPrint: could not print a job — $error');
          await _ackJob(job, success: false, error: error.toString());
          break;
        }
        printed++;
        await _ackJob(job, success: true);
      }
      return printed;
    } finally {
      _claimInFlight = false;
    }
  }

  /// Acknowledge a job after the printer has reported its outcome.
  ///
  /// A failed ack is logged but not retried here: the server lease expires
  /// after 60 seconds and the job becomes claimable again, at the cost of one
  /// possible duplicate print. The legacy claim path returns composite
  /// `order:type` ids, which have no queue row to acknowledge.
  Future<void> _ackJob(
    Object? job, {
    required bool success,
    String? error,
  }) async {
    if (job is! Map) return;
    final jobId = job['job_id'];
    if (jobId is! String || !_uuidPattern.hasMatch(jobId)) return;

    try {
      await _api.post('/print/jobs/$jobId/ack', {
        'success': success,
        if (error != null) 'error': error,
      });
    } catch (ackError) {
      debugPrint('AutoPrint: ack failed for $jobId — $ackError');
    }
  }

  /// The server sends ESC/POS bytes base64-encoded; anything else is skipped
  /// rather than allowed to fail the whole batch.
  List<int>? _decodeJobBytes(Object? job) {
    if (job is! Map) return null;
    final encoded = job['bytes'];
    if (encoded is! String || encoded.isEmpty) return null;
    try {
      return base64Decode(encoded);
    } on FormatException {
      return null;
    }
  }
}
