import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/core/utils/auth_exceptions.dart';
import 'package:madkrapow_merchant/features/orders/data/merchant_api_client.dart';
import 'package:madkrapow_merchant/features/printing/data/auto_print_service.dart';
import 'package:madkrapow_merchant/features/printing/data/escpos_printer.dart';
import 'package:madkrapow_merchant/features/printing/data/printer_settings.dart';
import 'package:mocktail/mocktail.dart';

class MockMerchantApiClient extends Mock implements MerchantApiClient {}

/// Records the bytes it is given, optionally failing on a given call so the
/// loop's stop behaviour can be observed.
class RecordingPrinter extends EscPosPrinter {
  RecordingPrinter({
    this.failOnCall,
    this.error = const PrinterUnreachableException('printer is offline'),
  });

  final int? failOnCall;
  final Object error;
  final printed = <List<int>>[];
  final printedSettings = <PrinterSettings>[];
  int calls = 0;

  @override
  Future<void> printBytes(PrinterSettings settings, List<int> bytes) async {
    calls++;
    if (failOnCall != null && calls >= failOnCall!) throw error;
    printedSettings.add(settings);
    printed.add(List<int>.of(bytes));
  }
}

const settings = PrinterSettings(host: '192.168.0.99', port: 9100);
const orderId = 'ef72d60e-9e92-4b0a-a0a9-cd3b4095780a';
const claimToken = '7b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e';

const jobIds = {
  'kitchen_docket': '11111111-1111-4111-8111-111111111111',
  'receipt': '22222222-2222-4222-8222-222222222222',
  'grabfood_ticket': '33333333-3333-4333-8333-333333333333',
};

Map<String, dynamic> job(String type, List<int> bytes) {
  return {
    'job_id': jobIds[type],
    'order_id': orderId,
    'type': type,
    'bytes': base64Encode(bytes),
    'claim_token': claimToken,
  };
}

void main() {
  late MockMerchantApiClient api;
  late RecordingPrinter printer;

  setUp(() {
    api = MockMerchantApiClient();
    printer = RecordingPrinter();
  });

  AutoPrintService buildService({PrinterSettings printerSettings = settings}) {
    return AutoPrintService(
      api: api,
      printer: printer,
      settings: () => printerSettings,
    );
  }

  void stubAck(String jobId, {bool fails = false}) {
    if (fails) {
      when(
        () => api.post('/print/jobs/$jobId/ack', any()),
      ).thenThrow(Exception('ack unavailable'));
    } else {
      when(
        () => api.post('/print/jobs/$jobId/ack', any()),
      ).thenAnswer((_) async => {'ok': true});
    }
  }

  test('prints every job and acknowledges each successful print', () async {
    var claimCalls = 0;
    when(() => api.post('/print/jobs/claim-staff')).thenAnswer((_) async {
      claimCalls++;
      return {
        'ok': true,
        'jobs': claimCalls == 1
            ? [
                job('kitchen_docket', [0x1B, 0x40, 0x01]),
                job('receipt', [0x1B, 0x40, 0x02]),
                job('grabfood_ticket', [0x1B, 0x40, 0x03]),
              ]
            : <Map<String, dynamic>>[],
      };
    });
    for (final id in jobIds.values) {
      stubAck(id);
    }

    final printed = await buildService().printPendingJobs();

    expect(printed, 3);
    expect(printer.printed, [
      [0x1B, 0x40, 0x01],
      [0x1B, 0x40, 0x02],
      [0x1B, 0x40, 0x03],
    ]);
    expect(printer.printedSettings, [settings, settings, settings]);
    // A full batch triggers one more claim, which comes back empty.
    verify(() => api.post('/print/jobs/claim-staff')).called(2);
    for (final id in jobIds.values) {
      final captured = verify(
        () => api.post('/print/jobs/$id/ack', captureAny()),
      ).captured;
      expect(captured.single, {'success': true, 'claim_token': claimToken});
    }
  });

  test('does not claim anything when the printer has no address', () async {
    final printed = await buildService(
      printerSettings: const PrinterSettings(host: '   ', port: 9100),
    ).printPendingJobs();

    expect(printed, 0);
    expect(printer.calls, 0);
    verifyNever(() => api.post('/print/jobs/claim-staff'));
  });

  test('does not claim anything when direct printing is disabled', () async {
    final printed = await buildService(
      printerSettings: const PrinterSettings(
        host: '192.168.0.99',
        port: 9100,
        enabled: false,
      ),
    ).printPendingJobs();

    expect(printed, 0);
    expect(printer.calls, 0);
    verifyNever(() => api.post('/print/jobs/claim-staff'));
  });

  test(
    'a printer failure after bytes may have been sent is acked uncertain and '
    'stops the loop, releasing the remaining batch as retryable',
    () async {
      printer = RecordingPrinter(failOnCall: 2);
      when(() => api.post('/print/jobs/claim-staff')).thenAnswer(
        (_) async => {
          'ok': true,
          'jobs': [
            job('kitchen_docket', [0x1B, 0x40, 0x01]),
            job('receipt', [0x1B, 0x40, 0x02]),
            job('grabfood_ticket', [0x1B, 0x40, 0x03]),
          ],
        },
      );
      for (final id in jobIds.values) {
        stubAck(id);
      }

      final printed = await buildService().printPendingJobs();

      expect(printed, 1);
      expect(printer.calls, 2);
      expect(printer.printed.single, [0x1B, 0x40, 0x01]);

      final first = verify(
        () => api.post(
          '/print/jobs/${jobIds['kitchen_docket']}/ack',
          captureAny(),
        ),
      ).captured;
      expect(first.single, {'success': true, 'claim_token': claimToken});

      final failed = verify(
        () => api.post('/print/jobs/${jobIds['receipt']}/ack', captureAny()),
      ).captured;
      expect(failed.single, {
        'success': false,
        'error': 'PRINT_OUTCOME_UNCERTAIN: printer is offline',
        'claim_token': claimToken,
      });

      // The third job was claimed but never sent to the printer: release it
      // as a plain retryable failure instead of letting the lease expire into
      // an uncertain state.
      final released = verify(
        () => api.post(
          '/print/jobs/${jobIds['grabfood_ticket']}/ack',
          captureAny(),
        ),
      ).captured;
      expect(released.single, {
        'success': false,
        'error': 'Not printed: the printer could not be reached.',
        'claim_token': claimToken,
      });
    },
  );

  test(
    'a printer that could not be reached is acked as retryable, not uncertain',
    () async {
      printer = RecordingPrinter(
        failOnCall: 1,
        error: const PrinterUnreachableException(
          'Could not reach the printer.',
          mayHavePrinted: false,
        ),
      );
      when(() => api.post('/print/jobs/claim-staff')).thenAnswer(
        (_) async => {
          'ok': true,
          'jobs': [
            job('kitchen_docket', [0x1B, 0x40, 0x01]),
            job('receipt', [0x1B, 0x40, 0x02]),
          ],
        },
      );
      for (final id in jobIds.values) {
        stubAck(id);
      }

      final printed = await buildService().printPendingJobs();

      expect(printed, 0);
      expect(printer.calls, 1);
      final failed = verify(
        () => api.post(
          '/print/jobs/${jobIds['kitchen_docket']}/ack',
          captureAny(),
        ),
      ).captured;
      expect(failed.single, {
        'success': false,
        'error': 'Could not reach the printer.',
        'claim_token': claimToken,
      });
      final released = verify(
        () => api.post('/print/jobs/${jobIds['receipt']}/ack', captureAny()),
      ).captured;
      expect(released.single, {
        'success': false,
        'error': 'Not printed: the printer could not be reached.',
        'claim_token': claimToken,
      });
    },
  );

  test(
    'an ack failure after a successful print is logged, not thrown',
    () async {
      when(() => api.post('/print/jobs/claim-staff')).thenAnswer(
        (_) async => {
          'ok': true,
          'jobs': [
            job('receipt', [0x1B, 0x40, 0x09]),
          ],
        },
      );
      stubAck(jobIds['receipt']!, fails: true);

      final printed = await buildService().printPendingJobs();

      expect(printed, 1);
      expect(printer.printed.single, [0x1B, 0x40, 0x09]);
    },
  );

  test('an auth failure returns zero without printing', () async {
    when(
      () => api.post('/print/jobs/claim-staff'),
    ).thenThrow(const AuthRequiredException('expired'));

    final printed = await buildService().printPendingJobs();

    expect(printed, 0);
    expect(printer.calls, 0);
  });

  test(
    'a job without usable bytes is acked as a retryable failure and skipped',
    () async {
      var claimCalls = 0;
      when(() => api.post('/print/jobs/claim-staff')).thenAnswer((_) async {
        claimCalls++;
        return {
          'ok': true,
          'jobs': claimCalls == 1
              ? [
                  {
                    'job_id': '44444444-4444-4444-8444-444444444444',
                    'order_id': orderId,
                    'bytes': '',
                    'claim_token': claimToken,
                  },
                  job('receipt', [0x1B, 0x40, 0x09]),
                ]
              : <Map<String, dynamic>>[],
        };
      });
      stubAck('44444444-4444-4444-8444-444444444444');
      stubAck(jobIds['receipt']!);

      final printed = await buildService().printPendingJobs();

      expect(printed, 1);
      expect(printer.printed.single, [0x1B, 0x40, 0x09]);
      final released = verify(
        () => api.post(
          '/print/jobs/44444444-4444-4444-8444-444444444444/ack',
          captureAny(),
        ),
      ).captured;
      expect(released.single, {
        'success': false,
        'error': 'Print job had no usable bytes.',
        'claim_token': claimToken,
      });
    },
  );

  test('the re-entrancy guard prevents a second concurrent claim', () async {
    final response = Completer<Map<String, dynamic>>();
    var claimCalls = 0;
    when(() => api.post('/print/jobs/claim-staff')).thenAnswer((_) {
      claimCalls++;
      // The first call hangs until the test completes it; the drain's second
      // round finds the queue empty.
      return claimCalls == 1
          ? response.future
          : Future.value({'ok': true, 'jobs': <Map<String, dynamic>>[]});
    });
    stubAck(jobIds['receipt']!);
    final service = buildService();

    final first = service.printPendingJobs();
    expect(await service.printPendingJobs(), 0);

    response.complete({
      'ok': true,
      'jobs': [
        job('receipt', [0x1B, 0x40, 0x07]),
      ],
    });
    expect(await first, 1);

    verify(() => api.post('/print/jobs/claim-staff')).called(2);
    expect(printer.printed.single, [0x1B, 0x40, 0x07]);
  });

  test(
    'drains a full batch by claiming again until the queue is empty',
    () async {
      var claimCalls = 0;
      when(() => api.post('/print/jobs/claim-staff')).thenAnswer((_) async {
        claimCalls++;
        return {
          'ok': true,
          'jobs': switch (claimCalls) {
            1 => [
              job('kitchen_docket', [0x01]),
              job('receipt', [0x02]),
              job('grabfood_ticket', [0x03]),
            ],
            2 => [
              job('receipt', [0x04]),
            ],
            _ => <Map<String, dynamic>>[],
          },
        };
      });
      for (final id in jobIds.values) {
        stubAck(id);
      }

      final printed = await buildService().printPendingJobs();

      expect(printed, 4);
      // The server omits jobs whose render failed, so only an empty response
      // ends the drain: round 3 comes back empty.
      expect(claimCalls, 3);
      expect(printer.printed, [
        [0x01],
        [0x02],
        [0x03],
        [0x04],
      ]);
    },
  );

  test('stops after _maxClaimRounds when the queue never drains', () async {
    var claimCalls = 0;
    when(() => api.post('/print/jobs/claim-staff')).thenAnswer((_) async {
      claimCalls++;
      return {
        'ok': true,
        'jobs': [
          job('kitchen_docket', [0x01]),
          job('receipt', [0x02]),
          job('grabfood_ticket', [0x03]),
        ],
      };
    });
    for (final id in jobIds.values) {
      stubAck(id);
    }

    final printed = await buildService().printPendingJobs();

    expect(printed, 15);
    expect(claimCalls, 5);
  });

  test(
    'stops draining when an ack fails so a later round cannot reprint',
    () async {
      var claimCalls = 0;
      when(() => api.post('/print/jobs/claim-staff')).thenAnswer((_) async {
        claimCalls++;
        return {
          'ok': true,
          'jobs': [
            job('kitchen_docket', [0x01]),
            job('receipt', [0x02]),
            job('grabfood_ticket', [0x03]),
          ],
        };
      });
      stubAck(jobIds['kitchen_docket']!, fails: true);

      final printed = await buildService().printPendingJobs();

      expect(printed, 1);
      expect(claimCalls, 1);
      expect(printer.printed, [
        [0x01],
      ]);
    },
  );

  test(
    'five consecutive failures of the first job never touch the queued second job',
    () async {
      printer = RecordingPrinter(
        failOnCall: 1,
        error: const PrinterUnreachableException(
          'printer is offline',
          mayHavePrinted: false,
        ),
      );
      when(() => api.post('/print/jobs/claim-staff')).thenAnswer(
        (_) async => {
          'ok': true,
          // The staff channel leases one job at a time, so the first job is
          // retried alone until it succeeds and the second stays unclaimed.
          'jobs': [
            job('kitchen_docket', [0x01]),
          ],
        },
      );
      stubAck(jobIds['kitchen_docket']!);
      stubAck(jobIds['receipt']!);

      final service = buildService();
      for (var attempt = 0; attempt < 5; attempt++) {
        expect(await service.printPendingJobs(), 0);
      }

      expect(printer.calls, 5);
      expect(printer.printed, isEmpty);
      verify(
        () => api.post('/print/jobs/${jobIds['kitchen_docket']}/ack', {
          'success': false,
          'error': 'printer is offline',
          'claim_token': claimToken,
        }),
      ).called(5);
      verifyNever(
        () => api.post('/print/jobs/${jobIds['receipt']}/ack', any()),
      );
    },
  );
}
