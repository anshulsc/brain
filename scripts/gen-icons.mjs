// Renders every icon file from the mark's geometry (src/components/icons/markGeometry.ts)
// and the dark palette in src/styles/tokens.css, so neither can drift from the app:
//
//   public/icon.svg, icon-192.png, icon-512.png, icon-maskable-512.png, apple-touch-icon.png
//   build/icon.icns
//
//   npx electron scripts/gen-icons.mjs
import { app, BrowserWindow } from 'electron';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(root, path), 'utf8');

const tokens = read('src/styles/tokens.css');
const token = (name) => {
  // First match is the dark @theme block.
  const hex = new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6})\\b`, 'i').exec(tokens)?.[1];
  if (!hex) throw new Error(`--color-${name} not found in tokens.css`);
  return hex;
};
const COLOR = {
  tileTop: token('raised'),
  tileBottom: token('void'),
  inkTop: token('ink-hi'),
  inkBottom: token('ink'),
  dark: token('void'),
  accent: token('accent'),
  amber: token('area-health'),
};

const { outputText } = ts.transpileModule(read('src/components/icons/markGeometry.ts'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const MARK = new Function('exports', `${outputText}; return exports.BRAND_MARK;`)({});

/** Runs in the renderer. `mark` is the mark's height as a share of the tile. */
function drawIcon(MARK, COLOR, { px, inset = 0, radius = 0, mark, lit = true, shadow = false }) {
  const { box, outline, rooms, lamp, barTip } = MARK;
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const mix = (from, to, t) => from.map((v, i) => Math.round(v + (to[i] - v) * t));
  const canvas = () => Object.assign(document.createElement('canvas'), { width: px, height: px });

  const icon = canvas();
  const ctx = icon.getContext('2d');
  const edge = px * inset;
  const tile = px - 2 * edge;
  const k = (tile * mark) / box.height;
  const ox = px / 2 - k * (box.x + box.width / 2);
  const oy = px / 2 - k * (box.y + box.height / 2);

  const tileFill = ctx.createLinearGradient(0, edge, 0, edge + tile);
  tileFill.addColorStop(0, COLOR.tileTop);
  tileFill.addColorStop(1, COLOR.tileBottom);
  ctx.save();
  if (shadow) {
    ctx.shadowColor = 'rgb(0 0 0 / 0.35)';
    ctx.shadowBlur = px * 0.0234;
    ctx.shadowOffsetY = px * 0.0098;
  }
  ctx.fillStyle = tileFill;
  ctx.beginPath();
  ctx.roundRect(edge, edge, tile, tile, px * radius);
  ctx.fill();
  ctx.restore();

  ctx.setTransform(k, 0, 0, k, ox, oy);
  const ink = ctx.createLinearGradient(0, box.y, 0, box.y + box.height);
  ink.addColorStop(0, COLOR.inkTop);
  ink.addColorStop(1, COLOR.inkBottom);
  ctx.save();
  if (lit) {
    ctx.shadowColor = 'rgb(0 0 0 / 0.45)';
    ctx.shadowBlur = px * 0.02;
    ctx.shadowOffsetY = px * 0.008;
  }
  ctx.fillStyle = ink;
  ctx.fill(new Path2D(outline));
  ctx.restore();

  if (!lit) {
    ctx.fillStyle = COLOR.dark;
    ctx.fill(new Path2D(rooms));
    ctx.fillStyle = COLOR.accent;
  } else {
    // The lamp really lights the rooms: each pixel averages what it can see of the
    // lamp's disc, so the crossbar throws a soft shadow and light leaks upstairs.
    const room = canvas();
    const rctx = room.getContext('2d');
    rctx.setTransform(k, 0, 0, k, ox, oy);
    rctx.fill(new Path2D(rooms));
    const image = rctx.getImageData(0, 0, px, px);
    const data = image.data;
    const SAMPLES = 64;
    const points = Array.from({ length: SAMPLES }, (_, i) => {
      const r = lamp.r * Math.sqrt((i + 0.5) / SAMPLES);
      const angle = i * 2.3999632; // golden angle: an even spread over the disc
      return [lamp.x + r * Math.cos(angle), lamp.y + r * Math.sin(angle)];
    });
    const [dark, hot] = [rgb(COLOR.dark), rgb(COLOR.accent)];
    const AMBIENT = 0.06;
    for (let j = 0, p = 0; j < px; j++) {
      for (let i = 0; i < px; i++, p += 4) {
        if (data[p + 3] === 0) continue;
        const x = (i + 0.5 - ox) / k;
        const y = (j + 0.5 - oy) / k;
        const aboveBar = y < barTip.y + barTip.r;
        let light = 0;
        for (const [sx, sy] of points) {
          const [dx, dy, tx, ty] = [x - sx, y - sy, barTip.x - sx, barTip.y - sy];
          const d2 = dx * dx + dy * dy;
          // Blocked when the ray has reached the bar and passes on its solid side.
          const blocked =
            aboveBar && tx * dx + ty * dy < d2 && (dx * ty - dy * tx) / Math.sqrt(d2) < barTip.r;
          if (!blocked) light += 1 / (1 + d2 / 260);
        }
        const glow = (AMBIENT + (1 - AMBIENT) * Math.min(1, (light / SAMPLES) * 1.15)) ** 1.35;
        // A fixed one-level ordered dither hides banding and keeps the output reproducible.
        const dither = (((i * 7 + j * 13) % 16) / 16 - 0.5) * 1.6;
        for (let c = 0; c < 3; c++) data[p + c] = dark[c] + (hot[c] - dark[c]) * glow * 0.94 + dither;
      }
    }
    rctx.putImageData(image, 0, 0);
    ctx.save();
    ctx.resetTransform();
    ctx.drawImage(room, 0, 0);
    ctx.restore();
    const bulb = ctx.createRadialGradient(lamp.x, lamp.y, 0, lamp.x, lamp.y, lamp.r);
    // Coral alone pales to pink; a little amber keeps the bulb incandescent.
    const filament = mix(hot, rgb(COLOR.amber), 0.45);
    for (const [stop, pale] of [[0, 0.92], [0.5, 0.62], [1, 0.26]]) {
      bulb.addColorStop(stop, `rgb(${mix(filament, rgb(COLOR.inkTop), pale).join(' ')})`);
    }
    ctx.fillStyle = bulb;
  }
  ctx.beginPath();
  ctx.arc(lamp.x, lamp.y, lamp.r, 0, Math.PI * 2);
  ctx.fill();
  return icon.toDataURL('image/png');
}

/** The favicon: flat, because a browser tab draws it at 16px. */
function flatSvg() {
  const { box, outline, rooms, lamp } = MARK;
  const k = 46 / box.height;
  const at = (start, size) => (32 - k * (start + size / 2)).toFixed(3);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="${COLOR.dark}"/>
  <g transform="translate(${at(box.x, box.width)} ${at(box.y, box.height)}) scale(${k.toFixed(4)})">
    <path fill="${COLOR.inkBottom}" fill-rule="evenodd" d="${outline}${rooms}"/>
    <circle cx="${lamp.x}" cy="${lamp.y}" r="${lamp.r}" fill="${COLOR.accent}"/>
  </g>
</svg>
`;
}

async function main() {
  app.dock?.hide();
  await app.whenReady();
  const win = new BrowserWindow({ show: false });
  await win.loadURL('about:blank');
  const render = async (path, options) => {
    const args = [MARK, COLOR, options].map((arg) => JSON.stringify(arg)).join(',');
    const url = await win.webContents.executeJavaScript(`(${drawIcon.toString()})(${args})`);
    writeFileSync(path, Buffer.from(url.split(',')[1], 'base64'));
  };
  const pub = (name) => join(root, 'public', name);

  writeFileSync(pub('icon.svg'), flatSvg());
  await render(pub('icon-192.png'), { px: 192, radius: 0.22, mark: 0.64 });
  await render(pub('icon-512.png'), { px: 512, radius: 0.22, mark: 0.64 });
  // Full bleed: the platform cuts its own corners. A maskable icon may lose all
  // but the central 80% circle, so its mark is smaller.
  await render(pub('apple-touch-icon.png'), { px: 180, mark: 0.62 });
  await render(pub('icon-maskable-512.png'), { px: 512, mark: 0.52 });

  const iconset = join(root, 'build/Brain.iconset');
  mkdirSync(iconset, { recursive: true });
  for (const size of [16, 32, 128, 256, 512]) {
    for (const [scale, suffix] of [[1, ''], [2, '@2x']]) {
      const px = size * scale;
      // Apple's macOS grid: an 824 tile with 185.4 corners on a 1024 canvas.
      const grid = { px, inset: 100 / 1024, radius: 185.4 / 1024, shadow: true };
      const small = size <= 32;
      await render(join(iconset, `icon_${size}x${size}${suffix}.png`), {
        ...grid,
        mark: small ? 0.7 : 0.6,
        lit: !small,
      });
    }
  }
  execFileSync('iconutil', ['--convert', 'icns', iconset, '--output', join(root, 'build/icon.icns')]);
  rmSync(iconset, { recursive: true });
  app.quit();
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
