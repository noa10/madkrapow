import 'dart:developer' as developer;

import '../../../generated/database.dart';
import '../../orders/data/merchant_api_client.dart';

/// Holds raw data fetched for the sales report.
class SalesReportData {
  final List<SalesReportOrder> orders;
  final List<OrderItemsRow> orderItems;
  final List<CategoriesRow> categories;
  final List<MenuItemsRow> menuItems;

  const SalesReportData({
    required this.orders,
    required this.orderItems,
    required this.categories,
    required this.menuItems,
  });
}

/// The shared web/merchant report projection, not a general order model.
class SalesReportOrder {
  final String id;
  final String orderNumber;
  final String status;
  final int subtotalCents;
  final int deliveryFeeCents;
  final int discountCents;
  final int reportAmountCents;
  final DateTime reportPaidAt;
  final String reportPaymentMethod;
  final bool reportDateEstimated;

  const SalesReportOrder({
    required this.id,
    required this.orderNumber,
    required this.status,
    required this.subtotalCents,
    required this.deliveryFeeCents,
    required this.discountCents,
    required this.reportAmountCents,
    required this.reportPaidAt,
    required this.reportPaymentMethod,
    required this.reportDateEstimated,
  });

  factory SalesReportOrder.fromJson(Map<String, dynamic> json) =>
      SalesReportOrder(
        id: json['id'] as String,
        orderNumber: json['order_number'] as String,
        status: json['status'] as String,
        subtotalCents: json['subtotal_cents'] as int,
        deliveryFeeCents: json['delivery_fee_cents'] as int,
        discountCents: json['discount_cents'] as int,
        reportAmountCents: json['report_amount_cents'] as int,
        reportPaidAt: DateTime.parse(json['report_paid_at'] as String),
        reportPaymentMethod: json['report_payment_method'] as String,
        reportDateEstimated: json['report_date_estimated'] as bool,
      );
}

const salesReportPaymentLabels = <String, String>{
  'cash': 'Cash',
  'qr_pay': 'QR payment',
  'stripe': 'Stripe (Card/GrabPay/FPX)',
  'billplz': 'Billplz (FPX)',
  'grabfood': 'GrabFood',
  'foodpanda': 'foodpanda',
  'shopeefood': 'ShopeeFood',
  'other': 'Other',
  'mixed': 'Mixed payment',
  'unknown': 'Unknown',
};

String salesReportPaymentLabel(String method) =>
    salesReportPaymentLabels[method] ?? salesReportPaymentLabels['unknown']!;

/// Use the Malaysian wall clock, not the device timezone. The returned UTC
/// object is a display proxy for DateFormat; do not send it as the paid instant.
DateTime salesReportMalaysiaTime(DateTime instant) =>
    instant.toUtc().add(const Duration(hours: 8));

/// Fetches sales report data from the server-side admin API.
/// Uses the service-role client on the server to bypass RLS.
class SalesReportsRepository {
  SalesReportsRepository(this._apiClient);

  final MerchantApiClient _apiClient;

  /// [preset] must be one of: today, yesterday, last7days, last30days, thisWeek,
  /// thisMonth, custom. [customStart] / [customEnd] are required when preset is 'custom'.
  Future<SalesReportData> fetchReport({
    required String preset,
    DateTime? customStart,
    DateTime? customEnd,
  }) async {
    final queryParams = <String, String>{'preset': preset};
    if (preset == 'custom') {
      if (customStart != null) {
        queryParams['start'] =
            '${customStart.year}-${customStart.month.toString().padLeft(2, '0')}-${customStart.day.toString().padLeft(2, '0')}';
      }
      if (customEnd != null) {
        queryParams['end'] =
            '${customEnd.year}-${customEnd.month.toString().padLeft(2, '0')}-${customEnd.day.toString().padLeft(2, '0')}';
      }
    }

    developer.log(
      '[SalesReports] Fetching with params: $queryParams',
      name: 'SalesReportsRepository',
    );
    final response = await _apiClient.get('/admin/sales-reports', queryParams);
    developer.log(
      '[SalesReports] Response keys: ${response.keys.toList()}',
      name: 'SalesReportsRepository',
    );

    final orders = _parseList(response, 'orders', SalesReportOrder.fromJson);
    final orderItems = _parseList(
      response,
      'orderItems',
      OrderItemsRow.fromJson,
    );
    final categories = _parseList(
      response,
      'categories',
      CategoriesRow.fromJson,
    );
    final menuItems = _parseList(response, 'menuItems', MenuItemsRow.fromJson);

    developer.log(
      '[SalesReports] Parsed: ${orders.length} orders, ${orderItems.length} items, ${categories.length} categories, ${menuItems.length} menuItems',
      name: 'SalesReportsRepository',
    );

    return SalesReportData(
      orders: orders,
      orderItems: orderItems,
      categories: categories,
      menuItems: menuItems,
    );
  }

  List<T> _parseList<T>(
    Map<String, dynamic> json,
    String key,
    T Function(Map<String, dynamic>) fromJson,
  ) {
    final list = json[key];
    if (list is! List) return [];
    return list.whereType<Map<String, dynamic>>().map(fromJson).toList();
  }
}
