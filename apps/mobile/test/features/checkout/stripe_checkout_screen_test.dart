import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_mobile/config/routes.dart';
import 'package:madkrapow_mobile/features/checkout/presentation/screens/stripe_checkout_screen.dart';

void main() {
  group('orderSuccessLocation', () {
    test('routes to the order success screen with the order id', () {
      expect(
        orderSuccessLocation('order-123'),
        '${AppRoutes.orderSuccess}?orderId=order-123',
      );
    });

    test('round-trips an order id that needs encoding', () {
      final location = orderSuccessLocation('order 123&source=stripe');
      final uri = Uri.parse(location);

      expect(uri.path, AppRoutes.orderSuccess);
      expect(uri.queryParameters['orderId'], 'order 123&source=stripe');
    });
  });
}
