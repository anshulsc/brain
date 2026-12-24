import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ComputerDaemonClient } from './daemon.js';

const helperBin = resolve('native/BrainComputerHelper');
const isMacWithBinary = process.platform === 'darwin' && existsSync(helperBin);

describe('BrainComputerHelper Unix-socket daemon', () => {
  it.skipIf(!isMacWithBinary)('authenticates via handshake, reports capabilities, and lists apps cleanly', async () => {
    const client = new ComputerDaemonClient(() => helperBin);
    try {
      const caps = await client.call('capabilities');
      expect(typeof caps.accessibility).toBe('boolean');
      expect(typeof caps.backgroundInput).toBe('boolean');
      const appsResult = await client.call('listApps');
      expect(Array.isArray(appsResult.apps)).toBe(true);
    } finally {
      client.stop();
    }
  });
});
