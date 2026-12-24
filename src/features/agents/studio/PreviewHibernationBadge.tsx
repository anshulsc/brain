import { MoonStar } from 'lucide-react';

interface Props {
  hibernated: boolean;
  onWake: () => void;
}

export function PreviewHibernationBadge({ hibernated, onWake }: Props) {
  if (!hibernated) return null;
  return (
    <button
      type="button"
      onClick={onWake}
      className="absolute inset-0 z-10 flex items-center justify-center bg-inset/95 text-ink-lo backdrop-blur-xs hover:bg-inset/85"
      aria-label="Wake hibernated preview"
    >
      <span className="inline-flex items-center gap-1.5 rounded-full border border-hair bg-base px-2.5 py-1 text-[11px] shadow-sm">
        <MoonStar size={12} className="text-accent" aria-hidden />
        Hibernated · Click to wake
      </span>
    </button>
  );
}
