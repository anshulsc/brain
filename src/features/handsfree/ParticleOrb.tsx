import { useEffect, useRef } from 'react';
import type { HandsFreeStatus } from '@shared/ipc/handsfree';
import { getOrbLevel } from './orbLevel';
import { createOrbScene, drawOrbScene, readOrbPalette, stepOrbScene, type OrbFrame } from './orbScene';

interface ParticleOrbProps {
  status: HandsFreeStatus;
  active: boolean;
  isDragging?: boolean;
  tilt?: { x: number; y: number };
  size?: number;
}

const NO_TILT = { x: 0, y: 0 };

export function ParticleOrb({
  status,
  active,
  isDragging = false,
  tilt = NO_TILT,
  size = 88,
}: ParticleOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameRef = useRef<OrbFrame>({ status, level: 0, active, dragging: isDragging, tilt });
  const redrawRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    frameRef.current = { status, level: 0, active, dragging: isDragging, tilt };
    // Under reduced motion there is no loop, so a change of state has to ask for its frame.
    redrawRef.current?.();
  }, [status, active, isDragging, tilt]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 2, 3);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const scene = createOrbScene();
    const palette = readOrbPalette();
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let handle: number | null = null;

    const draw = (): void => {
      frameRef.current.level = getOrbLevel();
      drawOrbScene(ctx, scene, frameRef.current, palette, size);
    };

    if (still) {
      // The eased values need a few passes to arrive; settle them, then hold the frame.
      redrawRef.current = () => {
        for (let i = 0; i < 40; i++) draw();
      };
      redrawRef.current();
    } else {
      const loop = (): void => {
        handle = null;
        if (document.hidden || !frameRef.current.active) {
          draw();
          return;
        }
        stepOrbScene(scene, frameRef.current);
        draw();
        handle = requestAnimationFrame(loop);
      };
      const sync = (): void => {
        if (handle !== null) cancelAnimationFrame(handle);
        handle = null;
        draw();
        if (!document.hidden && frameRef.current.active) handle = requestAnimationFrame(loop);
      };
      redrawRef.current = sync;
      document.addEventListener('visibilitychange', sync);
      sync();
      return () => {
        redrawRef.current = null;
        document.removeEventListener('visibilitychange', sync);
        if (handle !== null) cancelAnimationFrame(handle);
      };
    }

    return () => {
      redrawRef.current = null;
      if (handle !== null) cancelAnimationFrame(handle);
    };
  }, [size]);

  // Sized inline: the canvas is also used outside the orb window, where orb.css is not loaded.
  return <canvas ref={canvasRef} style={{ display: 'block', width: size, height: size }} />;
}
