import type { NoticeSettings } from '@/lib/storefront/notice'

/**
 * Pinned announcement bar.
 *
 * The track holds the message twice and slides by exactly -50%, so the moment
 * the first copy leaves the viewport the second copy sits where it started —
 * a seamless loop with no gap and no JS. Duration comes from the admin setting
 * (`animationDuration`); the keyframes, hover/focus pause and reduced-motion
 * opt-out live in globals.css because they cannot be expressed inline.
 */
export function NoticeBar({
  text,
  speedSeconds,
  bgColor,
  textColor,
}: Pick<NoticeSettings, 'text' | 'speedSeconds' | 'bgColor' | 'textColor'>) {
  return (
    <div
      className="notice-marquee-wrap relative overflow-hidden border-b border-black/10"
      style={{ backgroundColor: bgColor, color: textColor }}
      role="region"
      aria-label="Store announcement"
      data-testid="notice-bar"
    >
      <div className="flex w-max">
        <div
          className="notice-marquee flex w-max items-center"
          style={{ animationDuration: `${speedSeconds}s` }}
        >
          {/* The visible copy and the duplicate are identical; only the first
              is exposed to assistive tech so the message is announced once. */}
          <span className="whitespace-nowrap px-4 py-2 text-[12px] font-semibold uppercase tracking-[0.08em]">
            {text}
          </span>
          <span
            aria-hidden
            className="whitespace-nowrap px-4 py-2 text-[12px] font-semibold uppercase tracking-[0.08em]"
          >
            {text}
          </span>
        </div>
      </div>
    </div>
  )
}
