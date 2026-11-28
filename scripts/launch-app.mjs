#!/usr/bin/env node
/**
 * Open the patched standalone Antigravity app so its saved custom models load.
 * The installer stays side-effect free; this script only starts the app.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolveResources } from './deploy.mjs';

const STATE_DIR = '.antigravity-model-patch';

function fail(code, message) {
  throw Object.assign(new Error(`${code}: ${message}`), { code });
}
function isFile(filename) {
  try {
    return fs.statSync(filename).isFile();
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/** The executable sits next to the Resources directory in every supported layout. */
export function executableCandidates(resources, platform = process.platform) {
  const root = path.dirname(resources);
  return platform === 'darwin'
    ? [path.join(root, 'MacOS', 'Antigravity'), path.join(root, 'MacOS', 'Antigravity IDE')]
    : platform === 'win32'
      ? [path.join(root, 'Antigravity.exe'), path.join(root, 'antigravity.exe')]
      : [path.join(root, 'antigravity'), path.join(root, 'Antigravity')];
}

export function resolveAppExecutable(resources, options = {}) {
  const candidates = executableCandidates(resources, options.platform);
  const selected = options.executable ? path.resolve(options.executable) : candidates.find(isFile);
  if (!selected || !candidates.includes(selected) || !isFile(selected))
    fail(
      'APP_EXECUTABLE_NOT_FOUND',
      `No Antigravity executable beside ${resources}. Pass --executable with the installed app.`,
    );
  return selected;
}

/** A schema-1 state file means this installer patched the installation it points at. */
export function patchInstalled(resources) {
  const filename = path.join(resources, STATE_DIR, 'state.json');
  let state;
  try {
    state = JSON.parse(fs.readFileSync(filename, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    fail('INVALID_STATE', `Cannot read ${filename}; run the installer again.`);
  }
  return state?.schema === 1;
}

export async function launchApp(options = {}, hooks = {}) {
  const resources = resolveResources(options.resources);
  if (!patchInstalled(resources))
    fail('PATCH_MISSING', 'The addon is not installed for this app. Run node scripts/deploy.mjs before launching.');
  const executable = resolveAppExecutable(resources, options);
  const models = path.join(os.homedir(), '.gemini', 'antigravity', 'custom_models.json');
  const launch =
    hooks.launch ||
    ((filename) =>
      new Promise((resolve, reject) => {
        // The interactive app must stay visible: SW_HIDE leaves Electron's
        // first restored window invisible on Windows.
        const child = spawn(filename, [], {
          cwd: path.dirname(filename),
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
        child.once('error', reject);
      }));
  await launch(executable);
  return {
    action: 'launch',
    status: 'launched',
    executable,
    resources,
    models,
    modelsSaved: isFile(models),
  };
}

export function parseLaunchArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--resources' || arg === '--executable') {
      const value = args[++index];
      if (!value || value.startsWith('--')) fail('USAGE', `${arg} requires a path.`);
      options[arg.slice(2)] = value;
    } else if (arg === '--help' || arg === '-h') options.help = true;
    else fail('USAGE', `Unknown argument: ${arg}`);
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const options = parseLaunchArgs(process.argv.slice(2));
    if (options.help) console.log('Usage: node scripts/launch-app.mjs [--resources PATH] [--executable PATH]');
    else {
      const result = await launchApp(options);
      if (!result.modelsSaved) console.log('No saved custom models yet. Add one under Settings → Models in the app.');
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
