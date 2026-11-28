import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectDesktop, launchDesktop, logPath, parseDesktopArgs, settleLaunch } from '../../scripts/desktop.mjs';

const roots: string[] = [];

function fixture(options: { ide?: boolean } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-desktop-test-'));
  roots.push(root);
  const resources = path.join(root, 'resources');
  fs.mkdirSync(resources, { recursive: true });
  if (options.ide) fs.mkdirSync(path.join(resources, 'app', 'out'), { recursive: true });
  else fs.writeFileSync(path.join(resources, 'app.asar'), 'fixture');
  const executable = path.join(root, 'Antigravity.exe');
  fs.writeFileSync(executable, '');
  return { root, resources, executable };
}

/** Stand-in for an Electron child that keeps running or exits with a code. */
function handle(exitCode: number | null) {
  return { child: { exitCode } };
}

const pause = () => Promise.resolve();

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('desktop launcher', () => {
  it('inspects the Electron app and finds its executable', () => {
    const { resources, executable } = fixture();
    expect(inspectDesktop({ resources, platform: 'win32' })).toMatchObject({
      resources,
      executable,
      version: 'unknown',
    });
  });

  it('refuses the VS Code-based IDE layout', () => {
    const { resources } = fixture({ ide: true });
    expect(() => inspectDesktop({ resources, platform: 'win32' })).toThrow('NOT_DESKTOP_APP');
  });

  it('starts the proxy before opening the app with CLOUD_CODE_URL', async () => {
    const { resources, executable } = fixture();
    const order: string[] = [];
    const startService = vi.fn(async ({ port }: { port: number }) => {
      order.push(`proxy:${port}`);
    });
    const launch = vi.fn(async (filename: string, env: NodeJS.ProcessEnv) => {
      order.push('launch');
      expect(env.CLOUD_CODE_URL).toBe('http://127.0.0.1:50999');
      return handle(null);
    });
    const result = await launchDesktop({ resources, platform: 'win32' }, { startService, launch, sleep: pause });
    expect(order).toEqual(['proxy:50999', 'launch']);
    expect(launch).toHaveBeenCalledWith(executable, expect.any(Object));
    expect(result).toMatchObject({ action: 'launch', status: 'launched', endpoint: 'http://127.0.0.1:50999' });
  });

  it('reports a handoff to a running instance instead of a fresh window', async () => {
    const { resources } = fixture();
    const result = await launchDesktop(
      { resources, platform: 'win32' },
      {
        startService: vi.fn(),
        launch: vi.fn().mockResolvedValue(handle(0)),
        sleep: pause,
      },
    );
    expect(result).toMatchObject({ status: 'already-running', exitCode: 0 });
  });

  it('reports an app that exits with a failure code', async () => {
    const { resources } = fixture();
    const result = await launchDesktop(
      { resources, platform: 'win32' },
      {
        startService: vi.fn(),
        launch: vi.fn().mockResolvedValue(handle(9)),
        sleep: pause,
      },
    );
    expect(result).toMatchObject({ status: 'exited', exitCode: 9 });
  });

  it('treats a still-running child as launched', async () => {
    expect(await settleLaunch(handle(null), { settleMs: 0, sleep: pause })).toEqual({
      status: 'launched',
      code: null,
    });
    expect(await settleLaunch(undefined, { settleMs: 0 })).toEqual({ status: 'launched', code: null });
  });

  it('passes an explicit port and data directory to the service', async () => {
    const { resources } = fixture();
    const startService = vi.fn().mockResolvedValue(undefined);
    await launchDesktop(
      { resources, platform: 'win32', port: 51001, dataDir: 'C:\\models' },
      {
        startService,
        launch: vi.fn().mockResolvedValue(handle(null)),
        sleep: pause,
      },
    );
    expect(startService).toHaveBeenCalledWith({ port: 51001, dataDir: 'C:\\models' });
  });

  it('points at the app log per platform', () => {
    expect(logPath('win32', { APPDATA: 'C:\\AppData' })).toBe(
      path.join('C:\\AppData', 'Antigravity', 'logs', 'main.log'),
    );
    expect(logPath('darwin')).toContain(path.join('Library', 'Logs', 'Antigravity', 'main.log'));
  });

  it('rejects invalid arguments', () => {
    expect(parseDesktopArgs(['launch', '--port', '70000'])).toEqual({ action: 'launch', port: 70000 });
    expect(() => parseDesktopArgs(['start'])).toThrow('Use desktop check|launch');
    expect(() => parseDesktopArgs(['--port'])).toThrow('requires a value');
  });
});
