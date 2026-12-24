import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import './styles/globals.css';
import { App } from './App';
import { watchSystemTheme } from '@/core/state/theme';
import { watchForUpdates } from '@/core/utils/sw';
import { installErrorBeacon } from '@/core/utils/errorBeacon';

// Both outlive any React tree. The boot script in index.html has already
// painted the right theme; this only keeps `system` following the OS.
watchSystemTheme();
// On web, this makes a bad deploy recoverable by reopening the app rather than by
// finding DevTools on a phone — see lib/sw.ts for the incident behind it. The Mac
// app is updated by replacing its bundle, not by a service worker.
if (import.meta.env.VITE_DESKTOP !== 'true') watchForUpdates();
// Crashes become single rows in RTDB errors/brain/{uid}, readable only by the
// owner — silent failures are unobservable failures. Disabled in dev.
installErrorBeacon();

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing from index.html');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
