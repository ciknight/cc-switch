'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pkg = require('../../package.json');

const isWin = process.platform === 'win32';
let home, bin, entry, log, env;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cc-switch setup & %PATH% '));
  bin = isWin ? home : path.join(home, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  entry = path.join(bin, isWin ? 'cc-switch.cmd' : 'cc-switch');
  log = path.join(home, 'calls.log');
  const npm = path.join(home, 'npm-cli.js');
  // No real npm, user home, network or global command in the child environment.
  env = {
    HOME: home, USERPROFILE: home, PATH: bin, npm_execpath: npm,
    npm_config_offline: 'true', npm_config_dry_run: 'true', npm_config_prefix: home,
    LOG: log, VERSION: pkg.version, INIT_STATUS: '0',
    ...(isWin && { SystemRoot: process.env.SystemRoot, PATHEXT: '.EXE;.CMD' }),
  };
  fs.writeFileSync(npm, `
    const args = process.argv.slice(2).join(' ');
    require('fs').appendFileSync(process.env.LOG, args + '\\n');
    if (args === 'prefix -g') console.log(__dirname);
    if (args === process.env.FAIL) process.exitCode = 1;
  `);
  fs.writeFileSync(entry, isWin ? `@echo off
    echo %1>>"%LOG%"
    if "%1"=="--version" echo %VERSION%
    if "%1"=="init" exit /b %INIT_STATUS%
    exit /b 0
  ` : `#!/bin/sh
    echo "$1" >> "$LOG"
    if [ "$1" = --version ]; then echo "$VERSION"; else exit "$INIT_STATUS"; fi
  `, { mode: 0o755 });
});

afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function run(script = 'install') {
  const result = spawnSync(process.execPath, [require.resolve(`../../scripts/${script}`)], {
    cwd: home, env, encoding: 'utf8', timeout: 10000,
  });
  if (result.error) throw result.error;
  return { ...result, calls: fs.readFileSync(log, 'utf8').trim().split(/\r?\n/) };
}

test('setup runs the installed command and checks its version before init', () => {
  const result = run();
  expect(result.calls).toEqual(['install', 'install -g .', 'prefix -g', '--version', 'init']);
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('installed and configured');
});

test.each(['missing', 'stale'])('a %s global command prevents initialization', state => {
  if (state === 'missing') fs.unlinkSync(entry);
  else env.VERSION = '0.0.1';
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`Expected cc-switch ${pkg.version}`);
  expect(result.calls).not.toContain('init');
});

test('setup explains an unavailable PATH and distinguishes skipped configuration', () => {
  env.PATH = path.join(home, 'empty');
  env.INIT_STATUS = '2';
  env.FAIL = 'install -g .';
  const result = run();
  expect(result.calls).toContain('link');
  expect(result.status).toBe(0);
  expect(result.stderr).toContain(`Put ${bin} first on PATH`);
  expect(result.stdout).toContain('Configuration skipped');
  expect(result.stdout).not.toContain('installed and configured');
});

test('an earlier PATH entry cannot impersonate the installed command', () => {
  const shadow = path.join(home, 'shadow');
  fs.mkdirSync(shadow);
  fs.writeFileSync(path.join(shadow, path.basename(entry)), isWin ? '@exit /b 1' : '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  env.PATH = [shadow, bin].join(path.delimiter);
  const result = run();
  expect(result.status).toBe(0);
  expect(result.stderr).toContain(`Put ${bin} first on PATH`);
  expect(result.calls).toContain('init');
});

test('failed init fails setup', () => {
  env.INIT_STATUS = '1';
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Initialization failed');
});

test.each([0, 1])('teardown only uninstalls globally and reports status %i', status => {
  if (status) env.FAIL = 'uninstall -g cc-switch';
  const result = run('uninstall');
  expect(result.calls).toEqual(['uninstall -g cc-switch']);
  expect(result.status).toBe(status);
});
