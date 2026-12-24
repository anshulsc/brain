import { spawn, spawnSync } from 'node:child_process';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const native = spawnSync(process.execPath, ['scripts/build-native-helpers.mjs'], { stdio: 'inherit' });
if (native.status !== 0) process.exit(native.status ?? 1);
const compile = spawnSync(npm, ['run', 'build:desktop'], { stdio: 'inherit' });
if (compile.status !== 0) process.exit(compile.status ?? 1);

const url = 'http://127.0.0.1:5173';
const vite = spawn(
  npm,
  ['run', 'dev', '--', '--host', '127.0.0.1', '--port', '5173', '--strictPort'],
  {
    stdio: 'inherit',
    env: { ...process.env, VITE_DESKTOP: 'true', VITE_BASE: './' },
  },
);

let electron;
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  if (electron && !electron.killed) electron.kill();
  if (!vite.killed) vite.kill();
  process.exit(code);
}

process.on('SIGINT', () => {
  stop();
});
process.on('SIGTERM', () => {
  stop();
});
vite.on('exit', (code) => {
  stop(code ?? 0);
});

const deadline = Date.now() + 30_000;
while (Date.now() < deadline) {
  try {
    const response = await fetch(url);
    if (response.ok) break;
  } catch {
    // Vite is still starting.
  }
  await new Promise((resolve) => {
    setTimeout(resolve, 200);
  });
}

try {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Vite returned ${response.status}`);
} catch (error) {
  process.stderr.write(`Could not start Vite: ${String(error)}\n`);
  stop(1);
}

electron = spawn(npm, ['exec', '--no', '--', 'electron', '.'], {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RENDERER_URL: url },
});
electron.on('exit', (code) => {
  stop(code ?? 0);
});
