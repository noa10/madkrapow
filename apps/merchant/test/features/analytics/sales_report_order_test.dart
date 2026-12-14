import 'package:flutter_test/flutter_test.dart';
import 'package:intl/intl.dart';
import 'package:madkrapow_merchant/features/analytics/data/sales_reports_repository.dart';

void main() {
  test('reads ledger method, amount and date, not order metadata', () {
    final order = SalesReportOrder.fromJson({
      'id': 'test-sale',
      'order_number': 'POS-1',
      'status': 'picked_up',
      'created_at': '2026-12-14T05:00:00Z',
      'subtotal_cents': 1510,
      'total_cents': 1510,
      'delivery_fee_cents': 0,
      'discount_cents': 0,
      'report_amount_cents': 1500,
      'report_paid_at': '2026-12-13T15:59:59.999999Z',
      'report_payment_method': 'qr_pay',
      'report_date_estimated': false,
    });
    expect(order.reportAmountCents, 1500);
    expect(
      DateFormat(
        'yyyy-MM-dd HH:mm',
      ).format(salesReportMalaysiaTime(order.reportPaidAt)),
      '2026-12-13 23:59',
    );
    expect(salesReportPaymentLabel(order.reportPaymentMethod), 'QR payment');
    expect(order.reportDateEstimated, isFalse);
  });

  test('rolls over at Malaysia midnight and never assumes legacy cash', () {
    expect(
      DateFormat(
        'yyyy-MM-dd HH:mm',
      ).format(salesReportMalaysiaTime(DateTime.parse('2026-12-13T16:00:00Z'))),
      '2026-12-14 00:00',
    );
    expect(salesReportPaymentLabel('cash'), 'Cash');
    expect(salesReportPaymentLabel('unknown'), 'Unknown');
    expect(salesReportPaymentLabel(''), 'Unknown');
  });
}
