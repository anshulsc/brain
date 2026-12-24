import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

if (process.platform !== 'darwin') {
  process.stderr.write('The native helpers build only on macOS.\n');
  process.exit(1);
}

const builds = [
  {
    target: 'arm64-apple-macos13.0',
    sources: [
      'native/computer-helper/BackgroundInput.swift',
      'native/computer-helper/AXSnapshot.swift',
      'native/computer-helper/WindowCapture.swift',
      'native/computer-helper/main.swift',
    ],
    frameworks: ['Cocoa', 'ApplicationServices', 'CoreGraphics', 'ImageIO', 'PDFKit', 'ScreenCaptureKit', 'UniformTypeIdentifiers'],
    output: 'native/BrainComputerHelper',
  },
  {
    target: 'arm64-apple-macos12.0',
    sources: ['native/calendar-helper.swift'],
    frameworks: [],
    output: 'native/BrainCalendarHelper',
  },
];

for (const build of builds) {
  const args = [
    '-O',
    '-target',
    build.target,
    ...build.sources.map((source) => resolve(source)),
    ...build.frameworks.flatMap((fw) => ['-framework', fw]),
    '-o',
    resolve(build.output),
  ];
  const result = spawnSync('swiftc', args, { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
