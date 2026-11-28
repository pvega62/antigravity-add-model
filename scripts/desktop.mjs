#!/usr/bin/env node
/**
 * Open the standalone Antigravity desktop app against the local model proxy.
 * Mirrors `ide.mjs launch`: start the owned proxy, then open the app with the
 * endpoint the agy hub reads, without changing vendor files.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as asar from '@electron/asar';
import { resolveResources } from './deploy.mjs';
import { resolveAppExecutable } from './launch-app.mjs';

const SERVICE = fileURLToPath(new URL('./desktop-service.mjs', import.meta.url));
const DEFAULT_PORT = 50999;
// Electron starts, checks the single-instance lock and either opens a window or
// hands off to the running instance within a second. Wait long enough to tell
// those apart, because both look like a successful spawn.
const DEFAULT_SETTLE_MS = 3000;
const exec = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fail(code, message) {
  throw Object.assign(new Error(`${code}: ${message}`), { code });
}
function exists(filename) {
  try {
    fs.lstatSync(filename);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}
function versionOf(resources) {
  try {
    const pkg = JSON.parse(asar.extractFile(path.join(resources, 'app.asar'), 'package.json').toString());
    return String(pkg.version || 'unknown');
  } catch {
    return 'unknown';
  }
}

/** Where the app writes its Electron main-process log. */
export function logPath(platform = process.platform, env = process.env) {
  if (platform === 'win32') return path.join(env.APPDATA || os.homedir(), 'Antigravity', 'logs', 'main.log');
  if (platform === 'darwin') return path.join(os.homedir(), 'Library', 'Logs', 'Antigravity', 'main.log');
  return path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Antigravity', 'logs', 'main.log');
}

/** The desktop app is the Electron package, not the VS Code-based IDE. */
export function inspectDesktop(options = {}) {
  const resources = resolveResources(options.resources);
  if (exists(path.join(resources, 'app', 'out')))
    fail('NOT_DESKTOP_APP', 'This is the Antigravity IDE. Use npm run ide:launch instead.');
  const executable = resolveAppExecutable(resources, options);
  return { resources, executable, version: versionOf(resources) };
}

/** Watch the spawned app briefly: a live window keeps running, a handoff exits 0. */
export async function settleLaunch(handle, options = {}) {
  const child = handle && handle.child;
  if (!child) return { status: 'launched', code: null };
  const wait = options.settleMs === undefined ? DEFAULT_SETTLE_MS : options.settleMs;
  const pause = options.sleep || sleep;
  const deadline = Date.now() + wait;
  while (child.exitCode === null && Date.now() < deadline) await pause(Math.min(100, wait));
  if (child.exitCode === null) return { status: 'launched', code: null };
  return child.exitCode === 0 ? { status: 'already-running', code: 0 } : { status: 'exited', code: child.exitCode };
}

export async function launchDesktop(options = {}, hooks = {}) {
  const info = inspectDesktop(options);
  const port = options.port === undefined ? DEFAULT_PORT : Number(options.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail('INVALID_ARGUMENT', 'Port must be 1-65535.');
  const args = [SERVICE, 'start', '--port', String(port)];
  if (options.dataDir) args.push('--data-dir', path.resolve(options.dataDir));
  // The owned service verifies its listener before returning; a random process
  // on the port must never count as ready.
  const start =
    hooks.startService ||
    (async () => {
      await exec(process.execPath, args, { windowsHide: true, timeout: 30000, maxBuffer: 256 * 1024 });
    });
  await start({ port, dataDir: options.dataDir });
  const endpoint = `http://127.0.0.1:${port}`;
  // The desktop app's language server inherits the main process environment.
  // CLOUD_CODE_URL is the same variable the IDE hub reads, so the catalog and
  // generation go through the proxy while the app keeps its native behaviour.
  const env = { ...process.env, CLOUD_CODE_URL: endpoint };
  const launch =
    hooks.launch ||
    ((executable) =>
      new Promise((resolve, reject) => {
        const child = spawn(executable, [], {
          cwd: path.dirname(executable),
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
          env,
        });
        child.once('spawn', () => {
          child.unref();
          resolve({ child });
        });
        child.once('error', reject);
      }));
  const handle = await launch(info.executable, env);
  const outcome = await settleLaunch(handle, { settleMs: options.settleMs, sleep: hooks.sleep });
  return {
    action: 'launch',
    status: outcome.status,
    exitCode: outcome.code,
    resources: info.resources,
    executable: info.executable,
    version: info.version,
    endpoint,
  };
}

export function parseDesktopArgs(args) {
  const options = { action: args[0] && !args[0].startsWith('--') ? args.shift() : 'check' };
  if (!['check', 'launch'].includes(options.action)) fail('INVALID_ARGUMENT', 'Use desktop check|launch.');
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const value = args[index + 1];
    if (['--resources', '--executable', '--port', '--data-dir'].includes(arg)) {
      if (!value || value.startsWith('--')) fail('INVALID_ARGUMENT', `${arg} requires a value.`);
      options[
        { '--resources': 'resources', '--executable': 'executable', '--port': 'port', '--data-dir': 'dataDir' }[arg]
      ] = arg === '--port' ? Number(value) : value;
      index++;
    } else if (arg === '--help' || arg === '-h') options.help = true;
    else fail('INVALID_ARGUMENT', `Unknown argument: ${arg}`);
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const options = parseDesktopArgs(process.argv.slice(2));
    if (options.help)
      console.log(
        'Usage: node scripts/desktop.mjs [check|launch] [--resources PATH] [--executable PATH] [--port 50999] [--data-dir PATH]',
      );
    else {
      if (options.action === 'check') {
        console.log(JSON.stringify({ action: 'check', ...inspectDesktop(options) }, null, 2));
      } else {
        const result = await launchDesktop(options);
        console.log(JSON.stringify(result, null, 2));
        if (result.status === 'launched')
          console.log(`Opened Antigravity ${result.version}. Proxy: ${result.endpoint}`);
        else if (result.status === 'already-running')
          console.log(
            `An Antigravity instance already owns this profile, so the new process handed off and exited. ` +
              `The proxy is ready at ${result.endpoint}. Close the running instance (including a tray or hidden window) and run again if no window appeared.`,
          );
        else {
          console.error(
            `Antigravity exited with code ${result.exitCode} instead of opening. Check ${logPath()} for the reason.`,
          );
          process.exitCode = 1;
        }
      }
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
