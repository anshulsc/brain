import { describe, expect, it } from 'vitest';
import {
  buildSeatbeltProfile,
  escapeSbplString,
  resolveSandboxCommand,
} from './sandbox.js';

describe('macOS Seatbelt CLI sandbox', () => {
  it('escapes SBPL path literals and rejects control characters', () => {
    expect(escapeSbplString('/Users/dev/my "quoted" \\repo')).toBe(
      '/Users/dev/my \\"quoted\\" \\\\repo',
    );
    expect(() => escapeSbplString('/tmp/bad\npath')).toThrow('Unsafe control character');
    expect(() => escapeSbplString('/tmp/bad\0path')).toThrow('Unsafe control character');
  });

  it('returns null profile for full-access permission mode', () => {
    const profile = buildSeatbeltProfile({
      cwd: '/tmp/workspace',
      permissionMode: 'full-access',
    });
    expect(profile).toBeNull();
  });

  it('denies workspace writes in read-only mode and blocks sensitive credential reads', () => {
    const profile = buildSeatbeltProfile({
      cwd: '/Users/dev/project-alpha',
      permissionMode: 'read-only',
      homeDir: '/Users/dev',
      tempDir: '/tmp/brain-test',
    });
    expect(profile).not.toBeNull();
    expect(profile).toContain('(deny file-write*)');
    expect(profile).not.toContain('(allow file-write* (subpath "/Users/dev/project-alpha"))');
    expect(profile).toContain('(deny file-read* (subpath "/Users/dev/.ssh"))');
    expect(profile).toContain('(deny file-read* (subpath "/Users/dev/.aws"))');
    expect(profile).toContain('(deny file-read* (subpath "/Users/dev/.gnupg"))');
    expect(profile).toContain('(allow file-write* (subpath "/Users/dev/.claude"))');
  });

  it('allows scoped writes strictly inside workspace in workspace-write mode and supports offline flag', () => {
    const profile = buildSeatbeltProfile({
      cwd: '/Users/dev/project-beta',
      permissionMode: 'workspace-write',
      homeDir: '/Users/dev',
      tempDir: '/tmp/brain-test',
      extraWritablePaths: ['/tmp/orch-sock'],
      denyNetwork: true,
    });
    expect(profile).not.toBeNull();
    expect(profile).toContain('(allow file-write* (subpath "/Users/dev/project-beta"))');
    expect(profile).toContain('(allow file-write* (subpath "/tmp/orch-sock"))');
    expect(profile).toContain('(deny network-outbound)');
  });

  it('bypasses sandbox wrapping when sandbox=false or permissionMode=full-access', () => {
    const disabled = resolveSandboxCommand({
      executable: '/usr/local/bin/kimi',
      args: ['--prompt', 'hi'],
      cwd: '/tmp',
      permissionMode: 'read-only',
      sandbox: false,
    });
    expect(disabled).toEqual({
      executable: '/usr/local/bin/kimi',
      args: ['--prompt', 'hi'],
      sandboxed: false,
    });

    const fullAccess = resolveSandboxCommand({
      executable: '/usr/local/bin/claude',
      args: ['-p', 'hi'],
      cwd: '/tmp',
      permissionMode: 'full-access',
      sandbox: true,
    });
    expect(fullAccess.sandboxed).toBe(false);
    expect(fullAccess.executable).toBe('/usr/local/bin/claude');
  });
});
