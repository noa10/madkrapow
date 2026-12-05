/**
 * Cache identifiers for public storefront settings, kept in a module with no
 * server-only imports so both the query layer and API routes can share them.
 */
export const STORE_SETTINGS_CACHE_TAG = 'store-settings'

/** Public branding + the homepage notice bar, written from /admin/settings. */
export const STORE_BRANDING_CACHE_TAG = 'store-branding'
