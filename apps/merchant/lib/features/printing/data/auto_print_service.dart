import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../../../core/utils/auth_exceptions.dart';
import '../../orders/data/merchant_api_client.dart';
import 'escpos_printer.dart';
import 'printer_settings.dart';

/// How long to wait for the server to hand out pending jobs before giving up,
/// so a slow network never leaves a claim hanging.
const _claimTimeout = Duration(seconds: 30);

/// Upper bound on claim→print rounds per invocation, so one burst cannot spin.
const _maxClaimRounds = 5;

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
  /// The server leases a small batch so the 60-second lease covers a
  /// sequential print, and omits jobs whose render failed — so a short batch
  /// does not mean the queue is empty. Only an empty response ends the drain
  /// (up to [_maxClaimRounds] rounds).
  ///
  /// Returns the number of jobs printed. Stops at the first printer failure
  /// and reports how many were printed before it; the failed job is acked so
  /// staff can review an uncertain physical outcome without a blind retry.
  Future<int> printPendingJobs() async {
    if (_claimInFlight) return 0;

    final settings = _settings();
    if (!settings.isConfigured) return 0;

    _claimInFlight = true;
    try {
      var printed = 0;
      for (var round = 0; round < _maxClaimRounds; round++) {
        final Map<String, dynamic> response;
        try {
          response = await _api
              .post('/print/jobs/claim-staff')
              .timeout(_claimTimeout);
        } on AuthRequiredException {
          // The session expired mid-shift; the order screens handle sign-in.
          return printed;
        } catch (error) {
          debugPrint('AutoPrint: claim failed — $error');
          return printed;
        }

        final jobs = response['jobs'];
        if (jobs is! List || jobs.isEmpty) return printed;

        var failed = false;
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
            await _ackJob(
              job,
              success: false,
              error: 'PRINT_OUTCOME_UNCERTAIN: $error',
            );
            failed = true;
            break;
          } catch (error) {
            debugPrint('AutoPrint: could not print a job — $error');
            await _ackJob(
              job,
              success: false,
              error: 'PRINT_OUTCOME_UNCERTAIN: $error',
            );
            failed = true;
            break;
          }
          printed++;
          // A lost acknowledgement does not establish that no paper was
          // produced. The server parks an expired lease for staff review.
          if (!await _ackJob(job, success: true)) return printed;
        }
        if (failed) return printed;
      }
      return printed;
    } finally {
      _claimInFlight = false;
    }
  }

  /// Acknowledge a job after the printer has reported its outcome.
  ///
  /// The ack carries the claim token minted by the lease, so a stale device
  /// cannot mark a job another client is printing. Returns false when a queue
  /// job could not be acknowledged (or had no token), so the caller stops
  /// draining before a later round reclaims and reprints it.
  Future<bool> _ackJob(
    Object? job, {
    required bool success,
    String? error,
  }) async {
    if (job is! Map) return true;
    final jobId = job['job_id'];
    if (jobId is! String || !_uuidPattern.hasMatch(jobId)) return true;

    final claimToken = job['claim_token'];
    if (claimToken is! String || claimToken.isEmpty) {
      debugPrint('AutoPrint: job $jobId has no claim token; skipping ack');
      return false;
    }

    try {
      await _api.post('/print/jobs/$jobId/ack', {
        'success': success,
        'error': ?error,
        'claim_token': claimToken,
      });
      return true;
    } catch (ackError) {
      debugPrint('AutoPrint: ack failed for $jobId — $ackError');
      return false;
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
