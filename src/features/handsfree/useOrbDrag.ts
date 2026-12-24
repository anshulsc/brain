import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { handsFreeBridge } from '@/core/desktop/handsfreeBridge';

interface DragSession {
  id: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  lastTime: number;
  dragged: boolean;
  frame: number | null;
  pending: { x: number; y: number } | null;
}

export function useOrbDrag() {
  const session = useRef<DragSession | null>(null);
  const suppressClick = useRef(false);
  const [isDragging, setIsDragging] = useState(false);
  const [tilt, setTilt] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const movedTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (session.current?.frame !== null && session.current?.frame !== undefined) {
      window.cancelAnimationFrame(session.current.frame);
    }
    session.current = null;
    if (movedTimer.current !== null) window.clearTimeout(movedTimer.current);
    movedTimer.current = null;
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0) return;
    suppressClick.current = false;
    session.current = {
      id: event.pointerId,
      startX: event.screenX,
      startY: event.screenY,
      lastX: event.screenX,
      lastY: event.screenY,
      lastTime: event.timeStamp,
      dragged: false,
      frame: null,
      pending: null,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    void handsFreeBridge().drag('start', event.screenX, event.screenY).catch(() => undefined);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const active = session.current;
    if (!active || active.id !== event.pointerId) return;

    const dist = Math.hypot(event.screenX - active.startX, event.screenY - active.startY);
    if (dist >= 4 && !active.dragged) {
      active.dragged = true;
      setIsDragging(true);
    }
    if (!active.dragged) return;

    // Calculate instantaneous velocity for dynamic physics tilt
    const dt = Math.max(8, event.timeStamp - active.lastTime);
    const vx = (event.screenX - active.lastX) / dt;
    const vy = (event.screenY - active.lastY) / dt;
    active.lastX = event.screenX;
    active.lastY = event.screenY;
    active.lastTime = event.timeStamp;

    // Tilt into movement vector
    const tiltX = Math.max(-14, Math.min(14, Math.round(vx * 18)));
    const tiltY = Math.max(-10, Math.min(10, Math.round(vy * 14)));
    setTilt({ x: tiltX, y: tiltY });

    active.pending = { x: event.screenX, y: event.screenY };
    if (active.frame !== null) return;
    active.frame = window.requestAnimationFrame(() => {
      if (!session.current || !session.current.pending) return;
      session.current.frame = null;
      const point = session.current.pending;
      void handsFreeBridge().drag('move', point.x, point.y).catch(() => undefined);
    });
  };

  const finish = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const active = session.current;
    if (!active || active.id !== event.pointerId) return;
    if (active.frame !== null) window.cancelAnimationFrame(active.frame);
    if (active.dragged && active.pending) {
      void handsFreeBridge().drag('move', active.pending.x, active.pending.y).catch(() => undefined);
    }
    suppressClick.current = active.dragged;
    session.current = null;
    setIsDragging(false);
    setTilt({ x: 0, y: 0 });

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    void handsFreeBridge().drag('end', event.screenX, event.screenY).catch(() => undefined);
    if (movedTimer.current !== null) window.clearTimeout(movedTimer.current);
    movedTimer.current = window.setTimeout(() => {
      suppressClick.current = false;
      movedTimer.current = null;
    }, 0);
  };

  return {
    suppressClick: () => suppressClick.current,
    isDragging,
    tilt,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finish,
      onPointerCancel: finish,
      onLostPointerCapture: finish,
    },
  };
}
