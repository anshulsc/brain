// Builds and signs the Mac widgets: an extension macOS runs, and the helper Brain uses to
// hand it data. electron-builder copies both in as they are (`signIgnore`), because its
// one set of entitlements would take away the sandbox a widget must have.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const APP_ID = /^appId: (.+)$/m.exec(readFileSync('electron-builder.yml', 'utf8'))[1];
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const WORK = resolve('native/widgets/.build');
const EXTENSION = resolve('native/BrainWidgets.appex');
const HELPER = resolve('native/BrainWidgetHelper');

const run = (command, args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const plist = (path, value) => {
  writeFileSync(path, JSON.stringify(value));
  run('plutil', ['-convert', 'xml1', path]);
  return path;
};

/** The first certificate electron-builder would choose too. */
function signingIdentity() {
  // electron-builder's own switch for leaving this Mac's certificates alone.
  if (process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') return null;
  const lines = run('security', ['find-identity', '-v', '-p', 'codesigning']).split('\n');
  const line = lines.find((l) => l.includes('Developer ID Application')) ?? lines.find((l) => l.includes('Apple Development'));
  return line ? /[0-9A-F]{40}/.exec(line)[0] : null;
}

/** The app's colours, from the two complete themes in tokens.css. */
function palette() {
  const css = readFileSync('src/styles/tokens.css', 'utf8');
  const theme = (name) => {
    const block = css.slice(css.indexOf(`[data-md-theme='${name}'] {`));
    return Object.fromEntries([...block.slice(0, block.indexOf('}')).matchAll(/--color-([a-z-]+): #([0-9a-f]{6});/g)].map((m) => [m[1], m[2]]));
  };
  const [light, dark] = [theme('light'), theme('dark')];
  const pick = (token) => {
    if (!light[token] || !dark[token]) throw new Error(`tokens.css has no --color-${token} in both themes.`);
    return `scheme == .light ? Color(hex: 0x${light[token]}) : Color(hex: 0x${dark[token]})`;
  };
  const named = { void: 'void', base: 'base', hair: 'hair', soft: 'soft', inkHi: 'ink-hi', inkLo: 'ink-lo', inkFaint: 'ink-faint', accent: 'accent' };
  const areas = Object.keys(dark).filter((token) => token.startsWith('area-'));
  return `// Generated from src/styles/tokens.css by scripts/build-widgets.mjs.
import SwiftUI

extension Color {
    init(hex: UInt32) {
        self.init(.sRGB, red: Double(hex >> 16 & 255) / 255, green: Double(hex >> 8 & 255) / 255, blue: Double(hex & 255) / 255)
    }
}

enum Palette {
${Object.entries(named).map(([name, token]) => `    static func ${name}(_ scheme: ColorScheme) -> Color { ${pick(token)} }`).join('\n')}
    static func area(_ name: String?, _ scheme: ColorScheme) -> Color {
        switch name {
${areas.map((token) => `        case "${token.slice(5)}": return ${pick(token)}`).join('\n')}
        default: return accent(scheme)
        }
    }
}
`;
}

for (const path of [WORK, EXTENSION, HELPER]) rmSync(path, { recursive: true, force: true });
const identity = signingIdentity();
if (!identity) {
  process.stderr.write('No signing certificate on this Mac: building Brain without its widgets.\n');
  process.exit(0);
}
mkdirSync(WORK, { recursive: true });
mkdirSync(`${EXTENSION}/Contents/MacOS`, { recursive: true });
writeFileSync(`${WORK}/Palette.swift`, palette());

const info = { CFBundleShortVersionString: version, CFBundleVersion: version, CFBundleInfoDictionaryVersion: '6.0' };
plist(`${EXTENSION}/Contents/Info.plist`, {
  ...info,
  CFBundleIdentifier: `${APP_ID}.widgets`,
  CFBundleExecutable: 'BrainWidgets',
  CFBundleName: 'BrainWidgets',
  CFBundleDisplayName: 'Brain',
  CFBundlePackageType: 'XPC!',
  LSMinimumSystemVersion: '14.0',
  NSExtension: { NSExtensionPointIdentifier: 'com.apple.widgetkit-extension' },
});
const helperInfo = plist(`${WORK}/helper.plist`, { ...info, CFBundleIdentifier: APP_ID, CFBundleName: 'Brain' });

const source = (name) => resolve('native/widgets', name);
run('swiftc', [
  '-O', '-parse-as-library', '-application-extension', '-target', 'arm64-apple-macos14.0',
  ...['Store', 'Widgets', 'Today', 'Month', 'Habits', 'Garden', 'Card', 'Bundle'].map((name) => source(`${name}.swift`)), `${WORK}/Palette.swift`,
  '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain',
  '-o', `${EXTENSION}/Contents/MacOS/BrainWidgets`,
]);
// Swift runs top-level code only from a file called main.swift.
writeFileSync(`${WORK}/main.swift`, readFileSync(source('helper.swift')));
run('swiftc', [
  '-O', '-target', 'arm64-apple-macos12.0', source('Store.swift'), `${WORK}/main.swift`,
  '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', helperInfo,
  '-o', HELPER,
]);

const sign = (target, entitlements) => run('codesign', [
  '--force', '--sign', identity, '--options', 'runtime',
  ...(entitlements ? ['--entitlements', entitlements] : []), target,
]);
sign(HELPER);
// `codesign -dv` answers on stderr.
const team = /TeamIdentifier=(\w+)/.exec(run('/bin/sh', ['-c', 'codesign -dv "$0" 2>&1', HELPER]))[1];
const group = { 'com.apple.security.application-groups': [`${team}.${APP_ID}`] };
sign(HELPER, plist(`${WORK}/helper.entitlements`, group));
sign(EXTENSION, plist(`${WORK}/widgets.entitlements`, { 'com.apple.security.app-sandbox': true, ...group }));
