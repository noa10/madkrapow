import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_mobile/features/profile/data/store_settings_repository.dart';

void main() {
  group('StoreBranding.fromJson', () {
    test('parses the notice bar from the same row', () {
      final branding = StoreBranding.fromJson(const {
        'logo_url': 'https://cdn/logo.png',
        'hero_image_url': null,
        'store_name': 'Mad Krapow',
        'notice_enabled': true,
        'notice_text': 'Free delivery over RM 30',
        'notice_speed_seconds': 18,
        'notice_bg_color': '#E23744',
        'notice_text_color': '#FFFFFF',
      });

      expect(branding.storeName, 'Mad Krapow');
      expect(branding.notice.isShown, isTrue);
      expect(branding.notice.text, 'Free delivery over RM 30');
      expect(branding.notice.speedSeconds, 18);
      expect(branding.notice.bgColor, '#E23744');
    });

    test('defaults to a hidden notice bar when columns are absent', () {
      final branding = StoreBranding.fromJson(const {
        'store_name': 'Mad Krapow',
      });

      expect(branding.notice.isShown, isFalse);
      expect(branding.notice, isNotNull);
    });
  });
}
