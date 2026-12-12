#!/usr/bin/env node
'use strict';
// Shared by make install / npm run setup and the global-only uninstall script.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { version } = require('../package.json');

const ROOT = path.join(__dirname, '..');
const IS_WIN = process.platform === 'win32';

function run(command, args, cwd = ROOT, capture = false) {
  return spawnSync(command, args, {
    cwd, shell: false, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  });
}

function npm(args, capture = false) {
  // npm run supplies the CLI path. For direct Windows invocations use the npm
  // bundled with this Node executable, never a .cmd in the working directory.
  let cli = process.env.npm_execpath;
  if (!cli || !path.isAbsolute(cli) || path.basename(cli) !== 'npm-cli.js') {
    if (!IS_WIN) return run('npm', args, ROOT, capture);
    cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  }
  return run(process.execPath, [cli, ...args], ROOT, capture);
}

function onPath(entry) {
  const extensions = IS_WIN ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const ext of extensions) {
      const candidate = path.resolve(dir.replace(/^"(.*)"$/, '$1'), `cc-switch${ext}`);
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        fs.accessSync(candidate, fs.constants.X_OK);
        // An earlier, unrelated installation can shadow the new command.
        return fs.realpathSync.native(candidate) === fs.realpathSync.native(entry);
      } catch { /* Not executable here. */ }
    }
  }
  return false;
}

function main() {
  console.log('Installing dependencies');
  if (npm(['install']).status !== 0) throw new Error('npm install failed.');

  console.log('Registering global command `cc-switch`');
  if (npm(['install', '-g', '.']).status !== 0) {
    console.warn('Global installation failed. Trying `npm link` instead.');
    if (npm(['link']).status !== 0) throw new Error('Could not register cc-switch globally.');
  }

  const result = npm(['prefix', '-g'], true);
  const prefix = result.stdout?.trim();
  if (result.status !== 0 || !prefix || !path.isAbsolute(prefix)) {
    throw new Error('Could not determine the global npm prefix. Check `npm prefix -g`.');
  }
  const bin = IS_WIN ? prefix : path.join(prefix, 'bin');
  const entry = path.join(bin, IS_WIN ? 'cc-switch.cmd' : 'cc-switch');
  // Exercise the installed shim, not the checkout. cmd.exe only sees fixed
  // arguments: even a prefix containing shell metacharacters stays in cwd.
  const globalCli = (arg, capture = false) => IS_WIN
    ? run(path.join(process.env.SystemRoot, 'System32', 'cmd.exe'), ['/d', '/c', '.\\cc-switch.cmd', arg], bin, capture)
    : run(entry, [arg], bin, capture);
  const check = globalCli('--version', true);
  if (check.status !== 0 || check.stdout.trim() !== version) {
    throw new Error(`Expected cc-switch ${version} at ${entry}. Check your global npm installation.`);
  }
  console.log(`Verified cc-switch ${version} at ${entry}`);
  if (!onPath(entry)) {
    console.warn(`The current PATH does not resolve to this installation. Put ${bin} first on PATH and reopen your terminal.`);
  }

  console.log('Initializing configuration');
  const init = globalCli('init');
  if (init.status === 2) {
    console.log('cc-switch installed. Configuration skipped; existing settings were kept.');
    return;
  }
  if (init.status !== 0) throw new Error('Initialization failed. Retry with `cc-switch init`.');
  console.log('cc-switch is installed and configured. Run `cc-switch status` to see your settings.');
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}

module.exports = { npm };
