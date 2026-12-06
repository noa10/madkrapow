import { z } from 'zod'

/**
 * Storefront notice bar (the pinned marquee above the header).
 *
 * The settings live on `store_branding` because they are public storefront
 * copy, and that table is already broadcast to anonymous clients over
 * realtime. This module has no server-only imports so the homepage query, the
 * admin card, the realtime hook and tests can all share it.
 */
export type NoticeSettings = {
  enabled: boolean
  text: string
  speedSeconds: number
  bgColor: string
  textColor: string
}

/** Columns shared by the storefront read, the realtime hook and the admin API. */
export const NOTICE_COLUMNS =
  'notice_enabled, notice_text, notice_speed_seconds, notice_bg_color, notice_text_color'

export const NOTICE_SPEED_MIN = 5
export const NOTICE_SPEED_MAX = 120

/**
 * Rendered height of the bar. The layout shell adds exactly this to the pinned
 * stack height (`--notice-h`), so sticky navs and anchor offsets stay clear of
 * the bar instead of hiding under it.
 */
export const NOTICE_BAR_HEIGHT_PX = 32

export const DEFAULT_NOTICE_TEXT =
  'Fresh Thai street food, cooked to order — order now for pickup or delivery'

/** Fallback copy used when the bar is switched on but has no text yet. */
export const DEFAULT_NOTICE: NoticeSettings = {
  enabled: false,
  text: DEFAULT_NOTICE_TEXT,
  speedSeconds: 24,
  bgColor: '#00B14F',
  textColor: '#FFFFFF',
}

/** `#rgb` or `#rrggbb`; anything else falls back to the default colour. */
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR.test(value.trim())
}

/**
 * Expands `#rgb` to `#rrggbb`.
 *
 * The admin card pairs a hex text field with `<input type="color">`, which only
 * accepts six digits and coerces anything else to black — so a stored `#0B0`
 * would show a black swatch that disagrees with the preview (CSS renders the
 * short form fine). Both colours are stored and normalised in long form.
 */
export function expandHexColor(value: string): string {
  const trimmed = value.trim()
  if (!/^#[0-9a-fA-F]{3}$/.test(trimmed)) return trimmed
  const [, r, g, b] = trimmed
  return `#${r}${r}${g}${g}${b}${b}`
}

export function clampNoticeSpeed(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_NOTICE.speedSeconds
  return Math.min(NOTICE_SPEED_MAX, Math.max(NOTICE_SPEED_MIN, Math.round(value)))
}

type NoticeRow = {
  notice_enabled?: boolean | null
  notice_text?: string | null
  notice_speed_seconds?: number | null
  notice_bg_color?: string | null
  notice_text_color?: string | null
}

/**
 * Missing columns (a deploy older than the notice migration) read as disabled,
 * so a half-migrated database renders no bar rather than an empty one.
 *
 * The caller's row type varies (a Supabase select with a different column set,
 * a realtime payload), so this takes any object and reads only what it needs.
 */
export function normalizeNotice(row: object | null | undefined): NoticeSettings {
  const source = (row ?? {}) as NoticeRow
  const text = source.notice_text?.trim()
  return {
    enabled: source.notice_enabled === true && !!text,
    text: text || DEFAULT_NOTICE_TEXT,
    speedSeconds:
      typeof source.notice_speed_seconds === 'number'
        ? clampNoticeSpeed(source.notice_speed_seconds)
        : DEFAULT_NOTICE.speedSeconds,
    bgColor: isHexColor(source.notice_bg_color)
      ? expandHexColor(source.notice_bg_color)
      : DEFAULT_NOTICE.bgColor,
    textColor: isHexColor(source.notice_text_color)
      ? expandHexColor(source.notice_text_color)
      : DEFAULT_NOTICE.textColor,
  }
}

/**
 * PATCH body for the admin API. Strict, because the route writes straight to
 * the row: an unknown key must be a 400, not a silently ignored field.
 */
export const NoticePatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    text: z
      .string()
      .trim()
      .min(1, 'Notice text cannot be empty')
      // Long copy would scroll for minutes at a readable speed.
      .max(200, 'Keep the notice under 200 characters')
      .optional(),
    speedSeconds: z.number().int().min(NOTICE_SPEED_MIN).max(NOTICE_SPEED_MAX).optional(),
    bgColor: z.string().regex(HEX_COLOR, 'Use a hex colour like #00B14F').optional(),
    textColor: z.string().regex(HEX_COLOR, 'Use a hex colour like #FFFFFF').optional(),
  })
  .strict()

export type NoticePatch = z.infer<typeof NoticePatchSchema>

/** Maps the API's camelCase patch onto the table's snake_case columns. */
export function toNoticeColumns(patch: NoticePatch): Record<string, unknown> {
  const columns: Record<string, unknown> = {}
  if (patch.enabled !== undefined) columns.notice_enabled = patch.enabled
  if (patch.text !== undefined) columns.notice_text = patch.text
  if (patch.speedSeconds !== undefined) columns.notice_speed_seconds = patch.speedSeconds
  // Long form only: the admin colour swatch cannot represent `#rgb`.
  if (patch.bgColor !== undefined) columns.notice_bg_color = expandHexColor(patch.bgColor)
  if (patch.textColor !== undefined) columns.notice_text_color = expandHexColor(patch.textColor)
  return columns
}

/** Maps a row onto the camelCase wire shape the admin card speaks. */
export function toNoticeWire(row: NoticeRow | null | undefined): NoticeSettings {
  return normalizeNotice(row)
}
