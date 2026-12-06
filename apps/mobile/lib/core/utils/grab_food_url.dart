/// GrabFood storefront links.
///
/// Mirrors `apps/web/src/lib/storefront/links.ts`: the env value is a
/// convenience override; anything that is not a usable http(s) URL falls back
/// to the store's GrabFood listing.
library;

const String defaultGrabFoodUrl =
    'https://food.grab.com/my/en/restaurant/'
    'mad-krapow-ttdi-jaya-delivery/1-C36JLBD2PFD3LA';

/// Returns the GrabFood URL to open, or the store listing if [value] is
/// blank, a placeholder (`#`) or not an http(s) URL with a host.
String resolveGrabFoodUrl(String? value) {
  final trimmed = value?.trim() ?? '';
  if (trimmed.isEmpty || trimmed == '#') return defaultGrabFoodUrl;

  final uri = Uri.tryParse(trimmed);
  if (uri == null) return defaultGrabFoodUrl;
  final scheme = uri.scheme.toLowerCase();
  if ((scheme != 'https' && scheme != 'http') || uri.host.isEmpty) {
    return defaultGrabFoodUrl;
  }
  return trimmed;
}
