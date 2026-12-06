import { describe, expect, it } from 'vitest'
import {
  DEFAULT_NOTICE,
  DEFAULT_NOTICE_TEXT,
  NoticePatchSchema,
  clampNoticeSpeed,
  normalizeNotice,
  toNoticeColumns,
} from '@/lib/storefront/notice'

describe('normalizeNotice', () => {
  it('reads a complete row', () => {
    expect(
      normalizeNotice({
        notice_enabled: true,
        notice_text: '  Free delivery today only  ',
        notice_speed_seconds: 30,
        notice_bg_color: '#112233',
        notice_text_color: '#ABCDEF',
      })
    ).toEqual({
      enabled: true,
      text: 'Free delivery today only',
      speedSeconds: 30,
      bgColor: '#112233',
      textColor: '#ABCDEF',
    })
  })

  it('disables the bar when the column is missing (older deploy)', () => {
    expect(normalizeNotice(null)).toEqual(DEFAULT_NOTICE)
    expect(normalizeNotice({ notice_text: 'Hello there' }).enabled).toBe(false)
  })

  it('disables the bar when it is switched on with no text', () => {
    expect(normalizeNotice({ notice_enabled: true, notice_text: '   ' }).enabled).toBe(false)
  })

  it('clamps the duration into the readable range', () => {
    expect(normalizeNotice({ notice_speed_seconds: 1 }).speedSeconds).toBe(5)
    expect(normalizeNotice({ notice_speed_seconds: 999 }).speedSeconds).toBe(120)
  })

  it('falls back for invalid colours instead of emitting broken CSS', () => {
    const normalized = normalizeNotice({
      notice_enabled: true,
      notice_text: 'Hi',
      notice_bg_color: 'red',
      notice_text_color: 'javascript:alert(1)',
    })
    expect(normalized.bgColor).toBe(DEFAULT_NOTICE.bgColor)
    expect(normalized.textColor).toBe(DEFAULT_NOTICE.textColor)
  })

  it('keeps the default copy when the stored text is blank', () => {
    expect(normalizeNotice({ notice_text: '' }).text).toBe(DEFAULT_NOTICE_TEXT)
  })

  it('expands short hex so the admin colour swatch can represent it', () => {
    const notice = normalizeNotice({ notice_bg_color: '#0B0', notice_text_color: '#abc' })
    expect(notice.bgColor).toBe('#00BB00')
    expect(notice.textColor).toBe('#aabbcc')
  })
})

describe('clampNoticeSpeed', () => {
  it('rounds and rejects non-finite values', () => {
    expect(clampNoticeSpeed(19.4)).toBe(19)
    expect(clampNoticeSpeed(Number.NaN)).toBe(DEFAULT_NOTICE.speedSeconds)
  })
})

describe('NoticePatchSchema', () => {
  it('accepts a partial update', () => {
    expect(NoticePatchSchema.safeParse({ enabled: false }).success).toBe(true)
    expect(NoticePatchSchema.safeParse({ speedSeconds: 12 }).success).toBe(true)
  })

  it('rejects unknown keys, bad colours, empty text and out-of-range speed', () => {
    expect(NoticePatchSchema.safeParse({ noticed_enabled: true }).success).toBe(false)
    expect(NoticePatchSchema.safeParse({ bgColor: 'green' }).success).toBe(false)
    expect(NoticePatchSchema.safeParse({ text: '  ' }).success).toBe(false)
    expect(NoticePatchSchema.safeParse({ speedSeconds: 4 }).success).toBe(false)
    expect(NoticePatchSchema.safeParse({ speedSeconds: 121 }).success).toBe(false)
  })

  it('rejects text longer than the 200-character limit', () => {
    expect(NoticePatchSchema.safeParse({ text: 'a'.repeat(201) }).success).toBe(false)
  })
})

describe('toNoticeColumns', () => {
  it('maps camelCase onto the table columns, dropping unset fields', () => {
    expect(toNoticeColumns({ text: 'Hello', speedSeconds: 20 })).toEqual({
      notice_text: 'Hello',
      notice_speed_seconds: 20,
    })
  })

  it('stores colours in long hex form', () => {
    expect(toNoticeColumns({ bgColor: '#0B0', textColor: '#FFFFFF' })).toEqual({
      notice_bg_color: '#00BB00',
      notice_text_color: '#FFFFFF',
    })
  })
})
