'use client'

import { useEffect, useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import { NOTICE_BAR_HEIGHT_PX, type NoticeSettings } from '@/lib/storefront/notice'

/**
 * Pinned announcement bar.
 *
 * The track is split into two identical halves and slides by exactly -50%, so
 * the moment the first half leaves the bar the second sits where it started —
 * a seamless loop with no gap. A half only covers the bar if its copy is at
 * least as wide as the viewport, so the message is repeated until it does
 * (measured once on mount and whenever the bar or the text changes); without
 * that, a short notice leaves a blank band that widens and snaps back each
 * loop.
 *
 * Duration comes from the admin setting (`animationDuration`). The keyframes,
 * hover pause and reduced-motion opt-out live in globals.css because they
 * cannot be expressed inline; the button pauses the loop for keyboard and
 * touch visitors who cannot hover (WCAG 2.2.2).
 */
export function NoticeBar({
  text,
  speedSeconds,
  bgColor,
  textColor,
}: Pick<NoticeSettings, 'text' | 'speedSeconds' | 'bgColor' | 'textColor'>) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const copyRef = useRef<HTMLSpanElement | null>(null)
  const [copies, setCopies] = useState(1)
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    const measure = () => {
      const wrap = wrapRef.current
      const copy = copyRef.current
      if (!wrap || !copy) return
      const wrapWidth = wrap.clientWidth
      const copyWidth = copy.getBoundingClientRect().width
      if (wrapWidth <= 0 || copyWidth <= 0) return
      // Round up so one half of the track always fills the bar; the copy
      // includes its separator, so this errs a few pixels wide, never short.
      const needed = Math.max(1, Math.ceil(wrapWidth / copyWidth))
      setCopies((previous) => (previous === needed ? previous : needed))
    }

    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    if (observer && wrapRef.current) observer.observe(wrapRef.current)
    return () => observer?.disconnect()
  }, [text])

  return (
    <div
      className="notice-marquee-wrap relative flex items-stretch border-b border-black/10"
      style={{ backgroundColor: bgColor, color: textColor, height: NOTICE_BAR_HEIGHT_PX }}
      role="region"
      aria-label="Store announcement"
      data-testid="notice-bar"
    >
      <div ref={wrapRef} className="relative min-w-0 flex-1 overflow-hidden">
        {/* The repeated, animated copies are decorative: assistive tech gets
            the message once, from here. */}
        <p className="sr-only">{text}</p>
        <div
          className={`notice-marquee flex h-full w-max items-center ${paused ? 'notice-marquee-paused' : ''}`}
          style={{ animationDuration: `${speedSeconds}s` }}
          aria-hidden
          data-testid="notice-bar-track"
        >
          {[0, 1].map((half) => (
            <div key={half} className="flex w-max items-center">
              {Array.from({ length: copies }, (_, index) => (
                <span
                  key={index}
                  ref={half === 0 && index === 0 ? copyRef : undefined}
                  className="whitespace-nowrap px-4 text-[12px] font-semibold uppercase tracking-[0.08em]"
                >
                  {text}
                  <span className="px-6 opacity-50">•</span>
                </span>
              ))}
            </div>
          ))}
        </div>
      </div>

      <button
        type="button"
        onClick={() => setPaused((value) => !value)}
        aria-label={paused ? 'Resume announcement' : 'Pause announcement'}
        aria-pressed={paused}
        data-testid="notice-bar-toggle"
        className="flex shrink-0 items-center justify-center border-l border-black/10 px-3 transition hover:bg-black/10 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current"
      >
        {paused ? (
          <Play className="h-3.5 w-3.5" aria-hidden />
        ) : (
          <Pause className="h-3.5 w-3.5" aria-hidden />
        )}
      </button>
    </div>
  )
}
