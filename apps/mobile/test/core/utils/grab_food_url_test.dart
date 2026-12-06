import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_mobile/core/utils/grab_food_url.dart';

void main() {
  test('falls back to the store listing when unset or blank', () {
    expect(resolveGrabFoodUrl(null), defaultGrabFoodUrl);
    expect(resolveGrabFoodUrl(''), defaultGrabFoodUrl);
    expect(resolveGrabFoodUrl('   '), defaultGrabFoodUrl);
  });

  test('falls back on placeholder and malformed values', () {
    expect(resolveGrabFoodUrl('#'), defaultGrabFoodUrl);
    expect(resolveGrabFoodUrl('not-a-url'), defaultGrabFoodUrl);
    // Dart's Uri gives an empty authority here, unlike WHATWG URLs.
    expect(resolveGrabFoodUrl('https:///path'), defaultGrabFoodUrl);
    expect(resolveGrabFoodUrl('ftp://food.grab.com'), defaultGrabFoodUrl);
  });

  test('keeps valid http(s) URLs with a host', () {
    const custom = 'https://grab.com/my/store';
    expect(resolveGrabFoodUrl(custom), custom);
    expect(resolveGrabFoodUrl('  $custom  '), custom);
    expect(
      resolveGrabFoodUrl('http://localhost:3000/store'),
      'http://localhost:3000/store',
    );
    expect(resolveGrabFoodUrl(defaultGrabFoodUrl), defaultGrabFoodUrl);
  });
}
