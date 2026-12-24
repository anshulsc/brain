import { useCallback, useEffect, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { assistantBridge, bridgeError, type AiComputerPermissions } from '@/core/desktop/aiBridge';

export function ComputerSettings() {
  const [permissions, setPermissions] = useState<AiComputerPermissions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => {
    void assistantBridge().computerPermissions()
      .then((value) => { setPermissions(value); setError(null); })
      .catch((reason: unknown) => { setError(bridgeError(reason)); });
  }, []);
  useEffect(refresh, [refresh]);

  const setup = (): void => {
    setBusy(true);
    setError(null);
    void assistantBridge().computerSetup()
      .then(setPermissions)
      .catch((reason: unknown) => { setError(bridgeError(reason)); })
      .finally(() => { setBusy(false); refresh(); });
  };

  return (
    <section className="flex flex-col gap-3 pt-2 border-t border-hair" aria-labelledby="computer-settings">
      <div>
        <h3 id="computer-settings" className="text-sm text-ink-hi">Computer use</h3>
        <p className="mt-1 text-2xs text-ink-lo">
          On-demand screenshots go to Gemini only while a requested task runs. They are not saved locally. Navigation is automatic; typing and consequential actions require approval.
        </p>
      </div>
      <div className="flex items-center gap-3 text-2xs">
        <span className={permissions?.screen === 'granted' ? 'text-positive' : 'text-warning'}>
          Screen Recording: {permissions ? permissions.screen.replaceAll('-', ' ') : 'checking…'}
        </span>
        <span className={permissions?.accessibility ? 'text-positive' : 'text-warning'}>
          Accessibility: {permissions ? permissions.accessibility ? 'granted' : 'not granted' : 'checking…'}
        </span>
      </div>
      {error && <p role="alert" className="text-2xs text-negative">{error}</p>}
      <div className="flex gap-2">
        <Button size="sm" variant="accent" disabled={busy} onClick={setup}>{busy ? 'Checking…' : 'Set up permissions'}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={refresh}>Refresh</Button>
      </div>
    </section>
  );
}
