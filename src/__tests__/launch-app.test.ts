import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchApp, parseLaunchArgs, resolveAppExecutable } from '../../scripts/launch-app.mjs';

const roots: string[] = [];

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-launch-test-'));
  roots.push(root);
  const resources = path.join(root, 'resources');
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(path.join(resources, 'app.asar'), 'fixture');
  return { root, resources, executable: path.join(root, 'Antigravity.exe') };
}

function markPatched(resources: string) {
  const directory = path.join(resources, '.antigravity-model-patch');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'state.json'), JSON.stringify({ schema: 1, version: '2.0.1' }));
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('launch-app', () => {
  it('finds the Windows executable beside the resources directory', () => {
    const { resources, executable } = fixture();
    fs.writeFileSync(executable, '');
    expect(resolveAppExecutable(resources, { platform: 'win32' })).toBe(executable);
  });

  it('refuses an executable outside the supported installation', () => {
    const { resources } = fixture();
    fs.writeFileSync(path.join(path.dirname(resources), 'other.exe'), '');
    expect(() => resolveAppExecutable(resources, { platform: 'win32' })).toThrow('APP_EXECUTABLE_NOT_FOUND');
    expect(() =>
      resolveAppExecutable(resources, {
        platform: 'win32',
        executable: path.join(path.dirname(resources), 'other.exe'),
      }),
    ).toThrow('APP_EXECUTABLE_NOT_FOUND');
  });

  it('refuses to launch an installation the installer does not manage', async () => {
    const { resources } = fixture();
    await expect(launchApp({ resources })).rejects.toThrow('PATCH_MISSING');
  });

  it('launches a patched installation through the injected hook', async () => {
    const { resources, executable } = fixture();
    fs.writeFileSync(executable, '');
    markPatched(resources);
    const launch = vi.fn().mockResolvedValue(undefined);
    const result = await launchApp({ resources, platform: 'win32' }, { launch });
    expect(launch).toHaveBeenCalledWith(executable);
    expect(result).toMatchObject({
      action: 'launch',
      status: 'launched',
      executable,
      resources,
      modelsSaved: expect.any(Boolean),
    });
  });

  it('rejects unknown launcher arguments', () => {
    expect(() => parseLaunchArgs(['--port', '50999'])).toThrow('Unknown argument');
    expect(parseLaunchArgs(['--resources', 'C:\\Antigravity\\resources'])).toEqual({
      resources: 'C:\\Antigravity\\resources',
    });
  });
});
