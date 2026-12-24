import { Globe, SquareArrowOutUpRight } from 'lucide-react';

import { recogniseLink, type RecognisedLink } from '@/core/domain/links';
import { cx } from '@/core/utils/cx';

/**
 * A URL rendered as what it *is* — "YouTube · @veritasium" rather than 94
 * characters of query string. The whole badge is the anchor, so the hit target
 * is the label and not a 4px arrow.
 *
 * `rel="noreferrer noopener"` on every one: an external page opened with
 * `target="_blank"` gets a handle on this window otherwise.
 */
export function LinkBadge({
  url,
  size = 'md',
  showDetail = true,
}: {
  url: string | undefined;
  size?: 'sm' | 'md';
  showDetail?: boolean;
}) {
  const link = recogniseLink(url);
  if (!link) return null;
  return <RecognisedBadge link={link} size={size} showDetail={showDetail} />;
}

export function RecognisedBadge({
  link,
  size = 'md',
  showDetail = true,
}: {
  link: RecognisedLink;
  size?: 'sm' | 'md';
  showDetail?: boolean;
}) {
  const Icon = link.source?.icon ?? Globe;
  const detail = showDetail ? link.detail : undefined;

  return (
    <a
      href={link.clean}
      target="_blank"
      rel="noreferrer noopener"
      title={link.clean}
      className={cx(
        'group inline-flex items-center gap-1.5 rounded-xs border border-hair bg-inset',
        'text-ink-lo hover:text-ink-hi hover:border-soft',
        'transition-colors duration-(--duration-micro) max-w-full',
        // sm is 20px — the hit ring, not the badge, carries the 24px floor (2.5.8).
        size === 'sm'
          ? 'hit-target h-5 px-1.5 text-2xs'
          : 'h-6 px-2 text-2xs',
      )}
    >
      <Icon size={size === 'sm' ? 11 : 12} strokeWidth={1.5} className="shrink-0" aria-hidden />
      <span className="truncate">
        {link.source?.label ?? link.host}
        {detail && <span className="text-ink-faint"> · {detail}</span>}
      </span>
      <SquareArrowOutUpRight
        size={9}
        strokeWidth={1.5}
        aria-hidden
        className="shrink-0 opacity-0 group-hover:opacity-100 transition-opacity duration-(--duration-micro)"
      />
    </a>
  );
}

/** The one-line version for a table row: icon plus source name, no detail. */
export function LinkGlyph({ url }: { url: string | undefined }) {
  const link = recogniseLink(url);
  if (!link) return null;
  const Icon = link.source?.icon ?? Globe;
  return (
    <Icon
      size={12}
      strokeWidth={1.5}
      className="shrink-0 text-ink-faint"
      aria-label={link.source?.label ?? link.host}
    />
  );
}
