import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import './styles/globals.css';
import { PaneErrorBoundary } from '@/components/ui/PaneErrorBoundary';
import { OrbApp } from './features/handsfree/OrbApp';
import { watchSystemTheme } from '@/core/state/theme';

watchSystemTheme();

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing from orb.html');

createRoot(root).render(
  <StrictMode>
    <PaneErrorBoundary title="Hands-Free Orb" compact>
      <OrbApp />
    </PaneErrorBoundary>
  </StrictMode>,
);
