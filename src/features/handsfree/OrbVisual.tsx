import { CircleAlert, Hand } from 'lucide-react';
import type { HandsFreeStatus } from '@shared/ipc/handsfree';
import { ParticleOrb } from './ParticleOrb';

interface OrbVisualProps {
  status: HandsFreeStatus;
  active: boolean;
  isDragging?: boolean;
  tilt?: { x: number; y: number };
}

/** Mirrors `--orb-window` and `ORB_COLLAPSED` in desktop/orbGeometry.ts. */
const ORB_SIZE = 120;

export function OrbVisual({ status, active, isDragging = false, tilt }: OrbVisualProps) {
  const Glyph = status === 'approval' ? Hand : status === 'error' ? CircleAlert : null;

  return (
    <>
      <ParticleOrb
        status={status}
        active={active}
        isDragging={isDragging}
        size={ORB_SIZE}
        {...(tilt !== undefined ? { tilt } : {})}
      />
      {Glyph && (
        <span className="orb-glyph">
          <span className={status === 'approval' ? 'text-warning' : 'text-negative'}>
            <Glyph size={15} strokeWidth={2} />
          </span>
        </span>
      )}
    </>
  );
}
