import type { HandsFreeStatus } from '@shared/ipc/handsfree';

/* The orb is drawn into a canvas that fills a transparent native window, so two things
   hold for every mark here: nothing may reach the canvas edge (it would be cut off in a
   straight line and give the window's square away), and the orb must stay legible over
   any wallpaper, which is why it has a dark glass body rather than loose glowing dots. */

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface OrbPalette {
  accent: Rgb;
  warning: Rgb;
  negative: Rgb;
  thinking: Rgb;
  ink: Rgb;
  glass: Rgb;
}

export interface OrbFrame {
  status: HandsFreeStatus;
  level: number;
  active: boolean;
  dragging: boolean;
  tilt: { x: number; y: number };
}

interface ShellPoint {
  theta: number;
  phi: number;
  size: number;
  harmonic: number;
  bright: boolean;
}

interface Mote {
  angle: number;
  radius: number;
  lift: number;
  speed: number;
  size: number;
}

export interface OrbScene {
  shell: ShellPoint[];
  motes: Mote[];
  spin: number;
  pitch: number;
  pulse: number;
  level: number;
  tone: Rgb | null;
  energy: number;
}

const SHELL_COUNT = 44;
const MOTE_COUNT = 14;
const GOLDEN_ANGLE = 2.3999632;
const FOV = 170;

export function parseHex(value: string, fallback: Rgb): Rgb {
  const hex = /^#([0-9a-f]{6})/i.exec(value.trim())?.[1];
  if (!hex) return fallback;
  const n = Number.parseInt(hex, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** The orb's pigments come from the dark token set whatever the theme: its body is dark glass. */
export function readOrbPalette(): OrbPalette {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: Rgb): Rgb => parseHex(style.getPropertyValue(name), fallback);
  return {
    accent: read('--color-accent', { r: 200, g: 121, b: 74 }),
    warning: read('--color-warning', { r: 196, g: 162, b: 74 }),
    negative: read('--color-negative', { r: 168, g: 90, b: 80 }),
    thinking: read('--color-area-research', { r: 126, g: 140, b: 224 }),
    ink: { r: 245, g: 242, b: 236 },
    glass: { r: 11, g: 11, b: 12 },
  };
}

export function createOrbScene(): OrbScene {
  const shell: ShellPoint[] = [];
  for (let i = 0; i < SHELL_COUNT; i++) {
    const y = 1 - (i / (SHELL_COUNT - 1)) * 2;
    shell.push({
      theta: i * GOLDEN_ANGLE,
      phi: Math.asin(y),
      size: i % 6 === 0 ? 1.35 : 0.9,
      harmonic: 2 + (i % 3),
      bright: i % 6 === 0,
    });
  }
  const motes: Mote[] = [];
  for (let i = 0; i < MOTE_COUNT; i++) {
    motes.push({
      angle: (i / MOTE_COUNT) * Math.PI * 2,
      radius: 0.3 + ((i * 7) % 10) / 20,
      lift: (((i * 13) % 11) / 11 - 0.5) * 0.9,
      speed: 0.004 + ((i * 5) % 7) / 1400,
      size: 0.45 + ((i * 3) % 5) / 10,
    });
  }
  return { shell, motes, spin: 0, pitch: 0.35, pulse: 0, level: 0, tone: null, energy: 0.4 };
}

const rgba = (c: Rgb, a: number): string =>
  `rgba(${String(c.r)}, ${String(c.g)}, ${String(c.b)}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`;

const mix = (a: Rgb, b: Rgb, t: number): Rgb => ({
  r: Math.round(a.r + (b.r - a.r) * t),
  g: Math.round(a.g + (b.g - a.g) * t),
  b: Math.round(a.b + (b.b - a.b) * t),
});

function toneFor(status: HandsFreeStatus, palette: OrbPalette): Rgb {
  if (status === 'approval') return palette.warning;
  if (status === 'error') return palette.negative;
  if (status === 'connecting' || status === 'thinking') return palette.thinking;
  if (status === 'acting') return mix(palette.accent, palette.warning, 0.5);
  return palette.accent;
}

function spinFor(frame: OrbFrame): number {
  if (!frame.active) return 0.0016;
  if (frame.status === 'connecting' || frame.status === 'thinking') return 0.011;
  if (frame.status === 'acting') return 0.007;
  if (frame.status === 'speaking') return 0.005;
  return 0.0032;
}

/** Advance the scene one frame. Skipped entirely under reduced motion. */
export function stepOrbScene(scene: OrbScene, frame: OrbFrame): void {
  const spin = spinFor(frame);
  // The voice drives the turn as well as the light: louder is faster.
  scene.spin += spin * (1 + scene.level * 1.8);
  scene.pitch += spin * 0.35 * (1 + scene.level);
  scene.pulse += 0.018 + scene.level * 0.05;
  for (const mote of scene.motes) mote.angle += mote.speed * (1 + scene.level);
}

export function drawOrbScene(
  ctx: CanvasRenderingContext2D,
  scene: OrbScene,
  frame: OrbFrame,
  palette: OrbPalette,
  size: number,
): void {
  // Ease toward the target so a status change cross-fades instead of snapping.
  // The microphone is silent while Brain talks or works, so those states bring their own
  // movement; otherwise the orb would sit still exactly when the most is happening.
  const own =
    frame.status === 'speaking'
      ? 0.3 + 0.3 * Math.abs(Math.sin(scene.pulse * 2.3) * Math.sin(scene.pulse * 0.9 + 1))
      : frame.status === 'thinking' || frame.status === 'connecting' || frame.status === 'acting'
        ? 0.14 + 0.08 * Math.sin(scene.pulse * 1.6)
        : 0;
  const target = frame.active ? Math.min(1, Math.max(own, frame.level)) : 0;
  // Fast up, slower down: it jumps with a syllable and settles after it.
  scene.level += (target - scene.level) * (target > scene.level ? 0.4 : 0.12);
  const targetTone = toneFor(frame.status, palette);
  scene.tone = scene.tone ? mix(scene.tone, targetTone, 0.12) : targetTone;
  scene.energy += ((frame.active ? 1 : 0.4) - scene.energy) * 0.08;

  const { level, energy, tone } = scene;
  const c = size / 2;
  // Everything stays inside `limit`: the window is `size` square, the orb floats 2px either
  // way, and the rest is spare so the glow dies out well before the edge.
  const limit = c - 9;
  const body = size * 0.29 * (1 + level * 0.07);
  const breath = Math.sin(scene.pulse) * 0.5 + 0.5;

  ctx.clearRect(0, 0, size, size);

  // 1. Aura — the only light outside the body, gone before the window edge.
  const aura = ctx.createRadialGradient(c, c, body * 0.9, c, c, limit);
  aura.addColorStop(0, rgba(tone, (0.3 + level * 0.55 + breath * 0.06) * energy));
  aura.addColorStop(0.55, rgba(tone, (0.07 + level * 0.14) * energy));
  aura.addColorStop(1, rgba(tone, 0));
  ctx.fillStyle = aura;
  ctx.beginPath();
  ctx.arc(c, c, limit, 0, Math.PI * 2);
  ctx.fill();

  // 2. Wavefront while there is sound: one ring leaving the surface.
  if (level > 0.05) {
    ctx.lineWidth = 1;
    for (const offset of [0, 0.5]) {
      const t = (scene.pulse * 0.6 + offset) % 1;
      ctx.strokeStyle = rgba(tone, (1 - t) * level * 0.8);
      ctx.beginPath();
      ctx.arc(c, c, body + t * (limit - body - 1), 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // 3. Glass body.
  const glass = ctx.createRadialGradient(c - body * 0.3, c - body * 0.35, 0, c, c, body);
  glass.addColorStop(0, rgba(mix(palette.glass, tone, 0.22), 0.9));
  glass.addColorStop(0.7, rgba(mix(palette.glass, tone, 0.08), 0.88));
  glass.addColorStop(1, rgba(palette.glass, 0.84));
  ctx.fillStyle = glass;
  ctx.beginPath();
  ctx.arc(c, c, body, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.arc(c, c, body - 0.5, 0, Math.PI * 2);
  ctx.clip();

  // 4. Core light.
  const coreRadius = body * (0.4 + level * 0.5 + breath * 0.04);
  const core = ctx.createRadialGradient(c, c, 0, c, c, coreRadius);
  core.addColorStop(0, rgba(palette.ink, 0.85 * energy));
  core.addColorStop(0.3, rgba(mix(tone, palette.ink, 0.35), 0.5 * energy));
  core.addColorStop(1, rgba(tone, 0));
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(c, c, coreRadius, 0, Math.PI * 2);
  ctx.fill();

  // 5. The lattice: a turning shell of points, joined where they sit close.
  const yaw = scene.spin + (frame.tilt.x * Math.PI) / 180;
  const pitch = scene.pitch + (frame.tilt.y * Math.PI) / 180;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const cosX = Math.cos(pitch);
  const sinX = Math.sin(pitch);
  const shellRadius = body * 0.78;

  const project = (x: number, y: number, z: number): { x: number; y: number; depth: number; scale: number } => {
    const x1 = x * cosY + z * sinY;
    const z1 = -x * sinY + z * cosY;
    const y2 = y * cosX - z1 * sinX;
    const z2 = y * sinX + z1 * cosX;
    const scale = FOV / (FOV + z2);
    // depth: 0 at the back of the sphere, 1 at the front (z2 is negative toward the viewer).
    return { x: c + x1 * scale, y: c + y2 * scale, depth: 0.5 - z2 / (shellRadius * 2), scale };
  };

  const points = scene.shell.map((p) => {
    const swell = Math.sin(p.theta * p.harmonic + scene.pulse * 1.4) * Math.cos(p.phi * 1.5 + scene.pulse);
    const r = shellRadius * (1 + swell * level * 0.3);
    const stretch = frame.dragging ? 1.04 : 1;
    const projected = project(
      Math.cos(p.theta) * Math.cos(p.phi) * r * stretch,
      (Math.sin(p.phi) * r) / stretch,
      Math.sin(p.theta) * Math.cos(p.phi) * r,
    );
    return { ...projected, point: p };
  });

  const reach = body * 0.52;
  ctx.lineWidth = 0.5;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    if (!a) continue;
    for (let j = i + 1; j < points.length; j++) {
      const b = points[j];
      if (!b) continue;
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (distance >= reach) continue;
      const alpha = (1 - distance / reach) * Math.min(a.depth, b.depth) * (0.34 + level * 0.3) * energy;
      if (alpha < 0.02) continue;
      ctx.strokeStyle = rgba(tone, alpha);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }

  for (const { x, y, depth, scale, point } of points) {
    const alpha = (0.14 + depth * 0.82) * (0.55 + energy * 0.45);
    ctx.fillStyle = rgba(point.bright ? mix(tone, palette.ink, 0.7) : mix(tone, palette.ink, 0.2), alpha);
    ctx.beginPath();
    ctx.arc(x, y, point.size * scale * (0.7 + depth * 0.5) * (1 + level * 0.25), 0, Math.PI * 2);
    ctx.fill();
  }

  for (const mote of scene.motes) {
    const r = shellRadius * mote.radius;
    const { x, y, depth, scale } = project(Math.cos(mote.angle) * r, mote.lift * r, Math.sin(mote.angle) * r);
    const twinkle = 0.55 + 0.45 * Math.sin(scene.pulse * 1.3 + mote.angle * 3);
    ctx.fillStyle = rgba(palette.ink, (0.2 + depth * 0.45) * twinkle * energy);
    ctx.beginPath();
    ctx.arc(x, y, mote.size * scale, 0, Math.PI * 2);
    ctx.fill();
  }

  // 6. A soft highlight where the glass catches the light.
  const sheen = ctx.createRadialGradient(c - body * 0.38, c - body * 0.48, 0, c - body * 0.38, c - body * 0.48, body * 0.75);
  sheen.addColorStop(0, rgba(palette.ink, 0.16));
  sheen.addColorStop(1, rgba(palette.ink, 0));
  ctx.fillStyle = sheen;
  ctx.fillRect(c - body, c - body, body * 2, body * 2);
  ctx.restore();

  // 7. Rim: lit from above, tinted below.
  const rim = ctx.createLinearGradient(c, c - body, c, c + body);
  rim.addColorStop(0, rgba(mix(tone, palette.ink, 0.6), 0.75));
  rim.addColorStop(0.5, rgba(tone, 0.3 + 0.3 * energy));
  rim.addColorStop(1, rgba(tone, 0.55 * energy + 0.15));
  ctx.strokeStyle = rim;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(c, c, body - 0.5, 0, Math.PI * 2);
  ctx.stroke();
}
