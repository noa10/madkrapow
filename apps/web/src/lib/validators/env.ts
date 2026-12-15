import { z } from 'zod'

const envSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: z.string().startsWith('pk_'),
  // Stripe payments can be hidden without removing credentials. This is useful
  // while Stripe onboarding is pending or when Billplz is the only live rail.
  STRIPE_ENABLED: z.union([z.string(), z.boolean()]).transform(v =>
    typeof v === 'string' ? v === 'true' : v
  ).default(true),
  STRIPE_SECRET_KEY: z.string().startsWith('sk_').optional(),
  STRIPE_WEBHOOK_SECRET: z.string().startsWith('whsec_').optional(),
  // Billplz (Malaysian FPX gateway). Sandbox and production use separate
  // accounts, keys, and base URLs. All three credentials are required before
  // the checkout offers the method; the X Signature key is what makes the
  // callback trustworthy, so a partially configured account fails closed.
  BILLPLZ_ENABLED: z.union([z.string(), z.boolean()]).transform(v =>
    typeof v === 'string' ? v === 'true' : v
  ).default(true),
  BILLPLZ_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
  BILLPLZ_API_KEY: z.string().min(1).optional(),
  BILLPLZ_COLLECTION_ID: z.string().min(1).optional(),
  BILLPLZ_X_SIGNATURE_KEY: z.string().min(1).optional(),
  BILLPLZ_BASE_URL: z.string().url().optional(),
  // Public URL Billplz can reach. Defaults to NEXT_PUBLIC_URL + the webhook
  // path; override it when a tunnel (e.g. ngrok) fronts local development.
  BILLPLZ_CALLBACK_URL: z.string().url().optional(),
  // Origin the customer is returned to after paying. Defaults to
  // NEXT_PUBLIC_URL; set it to the tunnel origin during local sandbox testing
  // so the redirect does not send the customer to the production site.
  BILLPLZ_REDIRECT_BASE_URL: z.string().url().optional(),
  LALAMOVE_API_KEY: z.string().min(1).optional(),
  LALAMOVE_API_SECRET: z.string().min(1).optional(),
  LALAMOVE_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
  LALAMOVE_BASE_URL: z.string().url().optional(),
  LALAMOVE_MARKET: z.string().default('MY'),
  LALAMOVE_CITY_NAME: z.string().default('Shah Alam'),
  LALAMOVE_WEBHOOK_URL: z.string().url().optional(),
  LALAMOVE_ENABLED: z.union([z.string(), z.boolean()]).transform(v =>
    typeof v === 'string' ? v === 'true' : v
  ).default(true),
  LALAMOVE_DEFAULT_STANDARD_SERVICE_TYPE: z.string().default('MOTORCYCLE'),
  LALAMOVE_DEFAULT_BULK_SERVICE_TYPE: z.string().default('CAR'),
  LALAMOVE_POLLING_INTERVAL_MS: z.union([z.string(), z.number()]).transform(v =>
    typeof v === 'string' ? parseInt(v) : v
  ).default(30000),
  HUBBOPOS_ENABLED: z.union([z.string(), z.boolean()]).transform(v =>
    typeof v === 'string' ? v === 'true' : v
  ).default(false),
  HUBBOPOS_API_BASE_URL: z.string().url().optional(),
  HUBBOPOS_CLIENT_ID: z.string().min(1).optional(),
  HUBBOPOS_CLIENT_SECRET: z.string().min(1).optional(),
  HUBBOPOS_SCOPE: z.string().default('mexpos.partner_api'),
  HUBBOPOS_MERCHANT_ID: z.string().min(1).optional(),
  HUBBOPOS_LOCATION_ID: z.string().optional(),
  HUBBOPOS_SYNC_INTERVAL_MINUTES: z.union([z.string(), z.number()]).transform(v =>
    typeof v === 'string' ? parseInt(v) : v
  ).default(5),
  HUBBOPOS_REQUEST_TIMEOUT_MS: z.union([z.string(), z.number()]).transform(v =>
    typeof v === 'string' ? parseInt(v) : v
  ).default(10000),
  HUBBOPOS_MAX_RETRIES: z.union([z.string(), z.number()]).transform(v =>
    typeof v === 'string' ? parseInt(v) : v
  ).default(3),
  HUBBOPOS_CIRCUIT_BREAKER_THRESHOLD: z.union([z.string(), z.number()]).transform(v =>
    typeof v === 'string' ? parseInt(v) : v
  ).default(5),
  HUBBOPOS_CIRCUIT_BREAKER_RESET_MS: z.union([z.string(), z.number()]).transform(v =>
    typeof v === 'string' ? parseInt(v) : v
  ).default(60000),
  CRON_SECRET: z.string().min(1).optional(),
  GRABFOOD_ENABLED: z.union([z.string(), z.boolean()]).transform(v =>
    typeof v === 'string' ? v === 'true' : v
  ).default(false),
  GRABFOOD_ENV: z.enum(['mock', 'staging', 'production']).default('mock'),
  GRABFOOD_CLIENT_ID: z.string().min(1).optional(),
  GRABFOOD_CLIENT_SECRET: z.string().min(1).optional(),
  GRABFOOD_MERCHANT_ID: z.string().min(1).optional(),
  GRABFOOD_PARTNER_MERCHANT_ID: z.string().min(1).optional(),
  GRABFOOD_WEBHOOK_SECRET: z.string().min(1).optional(),
  GRABFOOD_WEBHOOK_SIGNATURE_HEADER: z.string().min(1).optional(),
  // Partner-issued OAuth credentials: Grab calls our token endpoint with these.
  GRABFOOD_PARTNER_CLIENT_ID: z.string().min(1).optional(),
  GRABFOOD_PARTNER_CLIENT_SECRET: z.string().min(1).optional(),
  // Optional separate signing key for partner bearer tokens (falls back to the
  // partner client secret). Rotating this invalidates all issued tokens.
  GRABFOOD_PARTNER_TOKEN_SECRET: z.string().min(16).optional(),
  GRABFOOD_PARTNER_TOKEN_TTL_SECONDS: z.union([z.string(), z.number()]).transform(v =>
    typeof v === 'string' ? parseInt(v) : v
  ).default(604800),
  // Grab's store acceptance mode. New partners should be AUTO; manual calls
  // POST /partner/v1/order/prepare and must be explicitly enabled.
  GRABFOOD_ACCEPTANCE_MODE: z.enum(['auto', 'manual']).default('auto'),
  // HMAC is only enforced when Grab confirms a project-specific signature.
  GRABFOOD_WEBHOOK_HMAC_REQUIRED: z.union([z.string(), z.boolean()]).transform(v =>
    typeof v === 'string' ? v === 'true' : v
  ).default(false),
  GRABFOOD_REQUEST_TIMEOUT_MS: z.union([z.string(), z.number()]).transform(v =>
    typeof v === 'string' ? parseInt(v) : v
  ).default(8000),
  HUBBO_MERCHANT_ENABLED: z.union([z.string(), z.boolean()]).transform(v =>
    typeof v === 'string' ? v === 'true' : v
  ).default(false),
  HUBBO_MERCHANT_BASE_URL: z.string().url().optional(),
  HUBBO_MERCHANT_ANDROID_ID: z.string().min(1).optional(),
  HUBBO_MERCHANT_DEVICE_ID: z.string().min(1).optional(),
  HUBBO_MERCHANT_API_KEY: z.string().min(1).optional(),
  PRINT_BRIDGE_SECRET: z.string().min(1).optional(),
  NEXT_PUBLIC_PRINT_BRIDGE_URL: z.string().url().optional(),
  NEXT_PUBLIC_PRINT_BRIDGE_TOKEN: z.string().min(1).optional(),
  // Durable print_jobs queue, now the only claim path. Doubles as a pause
  // switch: when false the claim endpoints return nothing (auto-print
  // paused, manual printing still works).
  PRINT_JOBS_V2: z.union([z.string(), z.boolean()]).transform(v =>
    typeof v === 'string' ? v === 'true' : v
  ).default(false),
  NEXT_PUBLIC_GOOGLE_MAPS_KEY: z.string().startsWith('AIza'),
  NEXT_PUBLIC_URL: z.string().url(),
  RESEND_API_KEY: z.string().startsWith('re_').optional(),
  ADMIN_EMAIL: z.string().trim().email().optional(),
  STORE_LATITUDE: z.union([z.string(), z.number()]).transform(v => typeof v === 'string' ? parseFloat(v) : v),
  STORE_LONGITUDE: z.union([z.string(), z.number()]).transform(v => typeof v === 'string' ? parseFloat(v) : v),
  STORE_ADDRESS: z.string().min(1),
  STORE_CITY: z.string().min(1).default('Kuala Lumpur'),
  STORE_PHONE: z.string().regex(/^\+60/),
  SENTRY_DSN: z.string().url().optional(),
  // Optional integration values must not drop the shared config defaults.
  // Telegram validates its own token and webhook secret before use.
  TELEGRAM_BOT_TOKEN: z.string().min(1).optional(),
  TELEGRAM_WEBHOOK_SECRET: z.string().min(1).optional(),
  TELEGRAM_KITCHEN_GROUP_CHAT_ID: z.string().min(1).optional(),
  WHATSAPP_ACCESS_TOKEN: z.string().min(1).optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().min(1).optional(),
  WHATSAPP_VERIFY_TOKEN: z.string().min(1).optional(),
})

type Env = z.infer<typeof envSchema>

let env: Env

const isServer = typeof window === 'undefined'

const envData = {
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
  STRIPE_ENABLED: process.env.STRIPE_ENABLED,
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
  BILLPLZ_ENABLED: process.env.BILLPLZ_ENABLED,
  BILLPLZ_ENV: process.env.BILLPLZ_ENV,
  BILLPLZ_API_KEY: process.env.BILLPLZ_API_KEY,
  BILLPLZ_COLLECTION_ID: process.env.BILLPLZ_COLLECTION_ID,
  BILLPLZ_X_SIGNATURE_KEY: process.env.BILLPLZ_X_SIGNATURE_KEY,
  BILLPLZ_BASE_URL: process.env.BILLPLZ_BASE_URL,
  BILLPLZ_CALLBACK_URL: process.env.BILLPLZ_CALLBACK_URL,
  BILLPLZ_REDIRECT_BASE_URL: process.env.BILLPLZ_REDIRECT_BASE_URL,
  LALAMOVE_API_KEY: process.env.LALAMOVE_API_KEY,
  LALAMOVE_API_SECRET: process.env.LALAMOVE_API_SECRET,
  LALAMOVE_ENV: process.env.LALAMOVE_ENV,
  LALAMOVE_BASE_URL: process.env.LALAMOVE_BASE_URL,
  LALAMOVE_MARKET: process.env.LALAMOVE_MARKET,
  LALAMOVE_CITY_NAME: process.env.LALAMOVE_CITY_NAME,
  LALAMOVE_WEBHOOK_URL: process.env.LALAMOVE_WEBHOOK_URL,
  LALAMOVE_ENABLED: process.env.LALAMOVE_ENABLED,
  LALAMOVE_DEFAULT_STANDARD_SERVICE_TYPE: process.env.LALAMOVE_DEFAULT_STANDARD_SERVICE_TYPE,
  LALAMOVE_DEFAULT_BULK_SERVICE_TYPE: process.env.LALAMOVE_DEFAULT_BULK_SERVICE_TYPE,
  LALAMOVE_POLLING_INTERVAL_MS: process.env.LALAMOVE_POLLING_INTERVAL_MS,
  HUBBOPOS_ENABLED: process.env.HUBBOPOS_ENABLED,
  HUBBOPOS_API_BASE_URL: process.env.HUBBOPOS_API_BASE_URL,
  HUBBOPOS_CLIENT_ID: process.env.HUBBOPOS_CLIENT_ID,
  HUBBOPOS_CLIENT_SECRET: process.env.HUBBOPOS_CLIENT_SECRET,
  HUBBOPOS_SCOPE: process.env.HUBBOPOS_SCOPE,
  HUBBOPOS_MERCHANT_ID: process.env.HUBBOPOS_MERCHANT_ID,
  HUBBOPOS_LOCATION_ID: process.env.HUBBOPOS_LOCATION_ID,
  HUBBOPOS_SYNC_INTERVAL_MINUTES: process.env.HUBBOPOS_SYNC_INTERVAL_MS,
  HUBBOPOS_REQUEST_TIMEOUT_MS: process.env.HUBBOPOS_REQUEST_TIMEOUT_MS,
  HUBBOPOS_MAX_RETRIES: process.env.HUBBOPOS_MAX_RETRIES,
  HUBBOPOS_CIRCUIT_BREAKER_THRESHOLD: process.env.HUBBOPOS_CIRCUIT_BREAKER_THRESHOLD,
  HUBBOPOS_CIRCUIT_BREAKER_RESET_MS: process.env.HUBBOPOS_CIRCUIT_BREAKER_RESET_MS,
  CRON_SECRET: process.env.CRON_SECRET,
  GRABFOOD_ENABLED: process.env.GRABFOOD_ENABLED,
  GRABFOOD_ENV: process.env.GRABFOOD_ENV,
  GRABFOOD_CLIENT_ID: process.env.GRABFOOD_CLIENT_ID,
  GRABFOOD_CLIENT_SECRET: process.env.GRABFOOD_CLIENT_SECRET,
  GRABFOOD_MERCHANT_ID: process.env.GRABFOOD_MERCHANT_ID,
  GRABFOOD_PARTNER_MERCHANT_ID: process.env.GRABFOOD_PARTNER_MERCHANT_ID,
  GRABFOOD_WEBHOOK_SECRET: process.env.GRABFOOD_WEBHOOK_SECRET,
  GRABFOOD_WEBHOOK_SIGNATURE_HEADER: process.env.GRABFOOD_WEBHOOK_SIGNATURE_HEADER,
  GRABFOOD_PARTNER_CLIENT_ID: process.env.GRABFOOD_PARTNER_CLIENT_ID,
  GRABFOOD_PARTNER_CLIENT_SECRET: process.env.GRABFOOD_PARTNER_CLIENT_SECRET,
  GRABFOOD_PARTNER_TOKEN_SECRET: process.env.GRABFOOD_PARTNER_TOKEN_SECRET,
  GRABFOOD_PARTNER_TOKEN_TTL_SECONDS: process.env.GRABFOOD_PARTNER_TOKEN_TTL_SECONDS,
  GRABFOOD_ACCEPTANCE_MODE: process.env.GRABFOOD_ACCEPTANCE_MODE,
  GRABFOOD_WEBHOOK_HMAC_REQUIRED: process.env.GRABFOOD_WEBHOOK_HMAC_REQUIRED,
  GRABFOOD_REQUEST_TIMEOUT_MS: process.env.GRABFOOD_REQUEST_TIMEOUT_MS,
  HUBBO_MERCHANT_ENABLED: process.env.HUBBO_MERCHANT_ENABLED,
  HUBBO_MERCHANT_BASE_URL: process.env.HUBBO_MERCHANT_BASE_URL,
  HUBBO_MERCHANT_ANDROID_ID: process.env.HUBBO_MERCHANT_ANDROID_ID,
  HUBBO_MERCHANT_DEVICE_ID: process.env.HUBBO_MERCHANT_DEVICE_ID,
  HUBBO_MERCHANT_API_KEY: process.env.HUBBO_MERCHANT_API_KEY,
  PRINT_BRIDGE_SECRET: process.env.PRINT_BRIDGE_SECRET,
  NEXT_PUBLIC_PRINT_BRIDGE_URL: process.env.NEXT_PUBLIC_PRINT_BRIDGE_URL,
  NEXT_PUBLIC_PRINT_BRIDGE_TOKEN: process.env.NEXT_PUBLIC_PRINT_BRIDGE_TOKEN,
  PRINT_JOBS_V2: process.env.PRINT_JOBS_V2,
  NEXT_PUBLIC_GOOGLE_MAPS_KEY: process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY,
  NEXT_PUBLIC_URL: process.env.NEXT_PUBLIC_URL,
  RESEND_API_KEY: process.env.RESEND_API_KEY,
  ADMIN_EMAIL: process.env.ADMIN_EMAIL,
  STORE_LATITUDE: process.env.STORE_LATITUDE || '3.1390',
  STORE_LONGITUDE: process.env.STORE_LONGITUDE || '101.6869',
  STORE_ADDRESS: process.env.STORE_ADDRESS || 'Mock Store Address',
  STORE_CITY: process.env.STORE_CITY || 'Kuala Lumpur',
  STORE_PHONE: process.env.STORE_PHONE || '+60123456789',
  SENTRY_DSN: process.env.SENTRY_DSN,
  TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN?.trim() || undefined,
  TELEGRAM_WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET || undefined,
  TELEGRAM_KITCHEN_GROUP_CHAT_ID: process.env.TELEGRAM_KITCHEN_GROUP_CHAT_ID,
  WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
  WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
  WHATSAPP_VERIFY_TOKEN: process.env.WHATSAPP_VERIFY_TOKEN,
}

if (process.env.SKIP_ENV_VALIDATION === 'true') {
  env = envData as unknown as Env
} else {
  const parsed = envSchema.safeParse(envData)

  if (!parsed.success) {
    if (isServer) {
      console.error('❌ Environment validation failed:')
      console.error(parsed.error.flatten().fieldErrors)
    }

    if (isServer) {
      const criticalServerVars = ['STRIPE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY']
      const missingCritical = parsed.error.issues.some(issue => criticalServerVars.includes(issue.path[0] as string))
      if (missingCritical) {
        throw new Error('Missing critical server environment variables.')
      }
    }
  }

  env = (parsed.data || envData) as unknown as Env
}

// Payment runtime flags must be typed even when the deployment bypasses general
// validation. Raw process.env values are strings, so `"false"` would otherwise
// be truthy and a disabled gateway would stay visible.
const paymentRuntimeSchema = envSchema.pick({
  STRIPE_ENABLED: true,
  BILLPLZ_ENABLED: true,
})
env = { ...env, ...paymentRuntimeSchema.parse(envData) }

// GrabFood runtime guards require typed flags and expiry values even when the
// deployment bypasses general validation or another integration fails parsing.
const grabFoodRuntimeSchema = envSchema.pick({
  GRABFOOD_ENABLED: true,
  GRABFOOD_ENV: true,
  GRABFOOD_WEBHOOK_HMAC_REQUIRED: true,
  GRABFOOD_PARTNER_TOKEN_TTL_SECONDS: true,
  GRABFOOD_REQUEST_TIMEOUT_MS: true,
  GRABFOOD_ACCEPTANCE_MODE: true,
})
env = { ...env, ...grabFoodRuntimeSchema.parse(envData) }

// Print queue runtime flag: `"false"` must stay false even when general
// validation is bypassed, otherwise the v2 path would silently activate.
const printRuntimeSchema = envSchema.pick({ PRINT_JOBS_V2: true })
env = { ...env, ...printRuntimeSchema.parse(envData) }

export { env }
