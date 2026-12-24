import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { X } from 'lucide-react';

import type { HandsFreeCommand, HandsFreeState } from '@shared/ipc/handsfree';
import { HANDS_FREE_IDLE } from '@shared/ipc/handsfree';
import { handsFreeBridge } from '@/core/desktop/handsfreeBridge';
import { cx } from '@/core/utils/cx';
import { ApprovalCloud } from './ApprovalCloud';
import { setOrbLevel } from './orbLevel';
import { OrbVisual } from './OrbVisual';
import { useOrbDrag } from './useOrbDrag';
import './orb.css';

/** Matches `orb-cloud-out` in orb.css. */
const CLOSE_MS = 140;

const sizeFor = (state: HandsFreeState): 'compact' | 'expanded' => (state.approvals.length > 0 ? 'expanded' : 'compact');

const resize = (size: 'collapsed' | 'compact' | 'expanded'): Promise<void> =>
  handsFreeBridge()
    .resize(size)
    .catch(() => undefined);

export function OrbApp() {
  const [state, setState] = useState<HandsFreeState>(HANDS_FREE_IDLE);
  const [shown, setShown] = useState(false);
  const [closing, setClosing] = useState(false);
  const wanted = useRef(false);
  const mounted = useRef(true);
  const closeTimer = useRef<number | null>(null);
  const drag = useOrbDrag();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      wanted.current = false;
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    };
  }, []);

  // The window and the cloud change in a fixed order so neither is ever seen half-done:
  // the (transparent) window grows first and only then does the cloud appear; on the way
  // back the cloud fades out and only then does the window shrink.
  const open = useCallback((size: 'compact' | 'expanded'): void => {
    wanted.current = true;
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
    setClosing(false);
    void resize(size).then(() => {
      if (mounted.current && wanted.current) setShown(true);
    });
  }, []);

  const close = useCallback((): void => {
    if (!wanted.current) return;
    wanted.current = false;
    setClosing(true);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setShown(false);
      setClosing(false);
      void resize('collapsed');
    }, CLOSE_MS);
  }, []);

  useEffect(() => {
    const bridge = handsFreeBridge();
    const receive = (next: HandsFreeState): void => {
      setState(next);
      if (!next.active) setOrbLevel(0);
      // Only what needs a click opens the cloud by itself.
      if (next.status === 'approval' || next.status === 'error') open(sizeFor(next));
      else if (next.status === 'idle') close();
    };
    const offState = bridge.onState(receive);
    const offLevel = bridge.onLevel(setOrbLevel);
    void bridge.snapshot().then((next) => {
      if (mounted.current) receive(next);
    }).catch(() => undefined);
    return () => {
      offState();
      offLevel();
    };
  }, [close, open]);

  // An approval arriving or leaving while the cloud is open changes how tall it is.
  const size = sizeFor(state);
  useEffect(() => {
    if (shown && !closing) void resize(size);
  }, [closing, shown, size]);

  const command = useCallback((next: HandsFreeCommand): void => {
    void handsFreeBridge().command(next).catch(() => undefined);
  }, []);

  const buttonStyle = {
    '--orb-tilt-x': `${String(drag.tilt.x)}deg`,
    '--orb-tilt-y': `${String(drag.tilt.y)}deg`,
  } as CSSProperties;

  return (
    <main className="orb-root">
      <div className="orb-drag">
        <button
          type="button"
          className={cx('orb-button', drag.isDragging && 'orb-button-dragging')}
          style={buttonStyle}
          aria-label={state.active ? `${state.caption}. ${shown ? 'Hide' : 'Show'} details` : 'Start hands-free Brain'}
          aria-expanded={shown}
          {...drag.handlers}
          onDragStart={(event) => {
            event.preventDefault();
          }}
          onClick={() => {
            if (drag.suppressClick()) return;
            if (!state.active && state.status !== 'error') command({ kind: 'start' });
            else if (wanted.current) close();
            else open(size);
          }}
        >
          <span aria-hidden className="orb-levitate">
            <OrbVisual status={state.status} active={state.active} isDragging={drag.isDragging} tilt={drag.tilt} />
          </span>
          <span className="sr-only" aria-live="polite">
            {state.caption}
          </span>
        </button>

        <button
          type="button"
          className="orb-mini-dismiss"
          aria-label="Stop and put the orb away"
          title="Stop and put away"
          onClick={() => {
            command({ kind: 'dismiss' });
          }}
        >
          <X size={11} strokeWidth={2.2} aria-hidden />
        </button>
      </div>

      {shown && <ApprovalCloud state={state} closing={closing} onCommand={command} onCollapse={close} />}
    </main>
  );
}
