import { ArrowLeft } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';

import { hasPreviousRoute } from '@/core/state/navigation';

export function BackButton({ className = '' }: { className?: string }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  if (pathname === '/') return null;
  return (
    <button
      type="button"
      aria-label="Go back"
      title="Go back"
      onClick={() => {
        if (hasPreviousRoute(window.history.state)) void navigate(-1);
        else void navigate('/');
      }}
      className={`grid place-items-center size-9 shrink-0 rounded-xs text-ink-faint hover:text-ink-hi hover:bg-raised transition-colors duration-(--duration-micro) ${className}`}
    >
      <ArrowLeft size={17} strokeWidth={1.5} aria-hidden />
    </button>
  );
}
