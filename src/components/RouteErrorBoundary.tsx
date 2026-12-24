import { useEffect } from 'react';
import { AlertTriangle, ArrowLeft, RefreshCw } from 'lucide-react';
import { useNavigate, useRouteError } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { log } from '@/core/utils/log';

export function RouteErrorBoundary() {
  const error = useRouteError();
  const navigate = useNavigate();
  useEffect(() => {
    log.error('A route failed unexpectedly', error);
  }, [error]);

  return (
    <main className="grid min-h-dvh place-items-center bg-void px-6 py-12 text-center">
      <div className="max-w-md">
        <AlertTriangle size={24} strokeWidth={1.5} className="mx-auto text-warning" aria-hidden />
        <h1 className="mt-5 font-display text-2xl text-ink-hi">This screen couldn’t finish loading.</h1>
        <p className="mt-3 text-sm leading-relaxed text-ink-lo">
          Your saved work is untouched. Try the screen again, or return to Today while I look into it.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button variant="quiet" onClick={() => { void navigate('/', { replace: true }); }}>
            <ArrowLeft size={15} aria-hidden /> Return to Today
          </Button>
          <Button variant="accent" onClick={() => { window.location.reload(); }}>
            <RefreshCw size={15} aria-hidden /> Try again
          </Button>
        </div>
      </div>
    </main>
  );
}
