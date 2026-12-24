/**
 * Service-worker update handling.
 *
 * This exists because of a real incident on the first deploy (2026-08-16). A
 * build shipped without its Firebase config, every device that visited
 * precached it, and the app then insisted the backend was not configured —
 * against a server that was serving the correct bundle the whole time.
 *
 * A broken deploy of a plain static site is fixed by a reload. A broken deploy
 * of a PWA installs itself, and GitHub Pages serves `sw.js` with
 * `cache-control: max-age=600` — browsers only bypass the HTTP cache when
 * fetching a worker script whose max-age exceeds 24h, so for ten minutes a
 * reload cannot even discover that a new worker exists. That is a long time to
 * stare at a wrong screen, and on a phone there is no DevTools to escape with.
 *
 * Two behaviours, both small:
 *
 *  - **Reload when a new worker takes over.** `registerType: 'autoUpdate'` sets
 *    `skipWaiting` and `clientsClaim`, so the new worker activates on its own —
 *    but the page already running keeps the old assets until something reloads
 *    it. Guarded on there having been a controller already, since the first
 *    install fires the same event and reloading a fresh page is pointless
 *    churn.
 *  - **Ask for an update when the tab comes back.** The browser's own check is
 *    tied to navigation, which an installed PWA does rarely: it is resumed from
 *    the background far more often than it is navigated to.
 */
import { log } from '@/core/utils/log';

/** Don't hammer the network on every tab switch. */
const UPDATE_INTERVAL_MS = 60 * 60 * 1000;

export function watchForUpdates(): void {
  if (!('serviceWorker' in navigator)) return;

  // Captured now: after the new worker claims the page this is non-null either
  // way, and the distinction between "updated" and "installed for the first
  // time" is exactly what decides whether a reload is warranted.
  const hadController = navigator.serviceWorker.controller !== null;

  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    window.location.reload();
  });

  let lastCheck = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - lastCheck < UPDATE_INTERVAL_MS) return;
    lastCheck = Date.now();
    navigator.serviceWorker.getRegistration().then(
      (reg) => reg?.update(),
      (err: unknown) => { log.warn('service worker update check failed', { err }); },
    );
  });
}
