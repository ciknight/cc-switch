'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { resolveClaudeBin, buildSpawnInvocation } = require('../launcher');

let root, cwd, dir;
beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cc switch launcher ')));
  cwd = path.join(root, 'project');
  dir = path.join(root, 'npm prefix');
  fs.mkdirSync(cwd);
  fs.mkdirSync(dir);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function linkNode(folder) {
  const target = path.join(folder, process.platform === 'win32' ? 'claude.exe' : 'claude');
  if (process.platform === 'win32') fs.writeFileSync(target, '');
  else fs.symlinkSync(process.execPath, target);
  return target;
}

test('only searches absolute PATH entries other than cwd and its aliases', () => {
  linkNode(cwd);
  const alias = path.join(root, 'alias');
  fs.symlinkSync(cwd, alias, 'junction');
  const entries = ['', '.', 'relative', cwd, alias];
  const env = { PATH: entries.join(path.delimiter) };
  expect(() => resolveClaudeBin({ cwd, env })).toThrow('CC_SWITCH_CLAUDE');
  const trusted = linkNode(dir);
  env.PATH += path.delimiter + (process.platform === 'win32' ? `"${dir}"` : dir);
  expect(resolveClaudeBin({ cwd, env })).toBe(trusted);
  env.CC_SWITCH_CLAUDE = process.execPath;
  expect(resolveClaudeBin({ cwd, env })).toBe(process.execPath);
});

test('rejects incomplete overrides without falling back to PATH', () => {
  linkNode(dir);
  for (const value of ['claude', './claude', dir, path.join(dir, 'missing')]) {
    expect(() => resolveClaudeBin({ env: { CC_SWITCH_CLAUDE: value, PATH: dir } })).toThrow('CC_SWITCH_CLAUDE');
  }
  for (const value of ['C:claude.exe', '\\claude.exe']) {
    expect(() => resolveClaudeBin({ env: { CC_SWITCH_CLAUDE: value }, platform: 'win32' })).toThrow('CC_SWITCH_CLAUDE');
  }
});

const windowsTest = process.platform === 'win32' ? test : test.skip;
const unixTest = process.platform === 'win32' ? test.skip : test;

unixTest('does not grant execute permission to a non-executable PATH candidate', () => {
  const file = path.join(dir, 'claude');
  fs.writeFileSync(file, '', { mode: 0o600 });
  expect(() => resolveClaudeBin({ env: { PATH: dir } })).toThrow('CC_SWITCH_CLAUDE');
  expect(fs.statSync(file).mode & 0o111).toBe(0);
});

const args = ['-p', 'hello world', 'say "hi"', 'a\\"b', 'C:\\with space\\', '%PATH%', '', '& | <> ^ !', '中文', '--', '--print'];

test.each([['linux', '/usr/local/bin/claude'], ['win32', 'C:\\tool dir\\claude.exe']])(
  'uses an argv array for direct %s launch', (platform, command) => {
    const settings = path.join(root, 'session settings.json');
    expect(buildSpawnInvocation(command, settings, args, platform)).toEqual({ command, args: ['--settings', settings, ...args] });
  });

function installShim(bin = 'cli.js') {
  const pkg = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code');
  const entry = path.join(pkg, bin);
  const shim = path.join(dir, 'claude.cmd');
  const manifest = path.join(pkg, 'package.json');
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(manifest, JSON.stringify({ name: '@anthropic-ai/claude-code', bin: { claude: bin } }));
  fs.writeFileSync(entry, `require('fs').writeFileSync(__dirname + '/result.json', JSON.stringify(process.argv.slice(2))); process.exitCode = 23;`);
  const target = `"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\${bin.replaceAll('/', '\\')}"`;
  const invoke = bin.endsWith('.exe') ? target : `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  ${target}`;
  fs.writeFileSync(shim, `@ECHO off\r\nSET dp0=%~dp0\r\n${invoke}   %*\r\n`);
  return { pkg, manifest, entry, shim };
}

test('runs a real Node stand-in through the npm JS entry with exact argv and exit code', () => {
  const { pkg, shim } = installShim();
  const settings = path.join(root, 'session settings.json');
  const inv = buildSpawnInvocation(shim, settings, args, 'win32');
  expect(inv.command).toBe(process.execPath);
  const result = spawnSync(inv.command, inv.args, { cwd, env: { HOME: root, USERPROFILE: root } });
  expect(result.status).toBe(23);
  expect(JSON.parse(fs.readFileSync(path.join(pkg, 'result.json'), 'utf8'))).toEqual(['--settings', settings, ...args]);
});

windowsTest('CLI passes real argv via npm shim, forwards child status and deletes temporary credentials', () => {
  const { pkg, entry } = installShim();
  fs.writeFileSync(entry, `
    const fs = require('fs');
    const args = process.argv.slice(2);
    const { env } = JSON.parse(fs.readFileSync(args[1], 'utf8'));
    fs.writeFileSync(__dirname + '/result.json', JSON.stringify(args));
    process.exitCode = env.ANTHROPIC_AUTH_TOKEN === 'fake-secret' ? 19 : 42;
  `);
  const ccDir = path.join(root, '.cc-switch');
  fs.mkdirSync(path.join(ccDir, 'profiles'), { recursive: true });
  fs.writeFileSync(path.join(ccDir, 'private.json'), JSON.stringify({
    ANTHROPIC_AUTH_TOKEN: 'fake-secret', ANTHROPIC_BASE_URL: 'https://api.test',
  }));
  fs.writeFileSync(path.join(ccDir, 'base.json'), '{}');
  fs.writeFileSync(path.join(ccDir, 'profiles', 'fake.json'), '{}');
  const cli = path.resolve(__dirname, '../../bin/cli.js');
  const result = spawnSync(process.execPath, [cli, 'env', 'fake', '--', ...args], {
    cwd, encoding: 'utf8', timeout: 10000,
    env: { HOME: root, USERPROFILE: root, TEMP: root, TMP: root, PATH: dir },
  });
  expect(result.status).toBe(19);
  expect(result.stdout + result.stderr).not.toContain('fake-secret');
  const actual = JSON.parse(fs.readFileSync(path.join(pkg, 'result.json'), 'utf8'));
  expect(actual[0]).toBe('--settings');
  expect(path.dirname(actual[1])).toBe(root);
  expect(fs.existsSync(actual[1])).toBe(false);
  expect(actual.slice(2)).toEqual(args);
});

test('recognizes the native npm bin without starting a shell', () => {
  const { entry, shim } = installShim('bin/claude.exe');
  expect(buildSpawnInvocation(shim, 's', args, 'win32')).toEqual({ command: entry, args: ['--settings', 's', ...args] });
});

test('rejects unrecognized wrappers, unrelated packages and escaping or missing bin files', () => {
  const { manifest, shim, entry } = installShim();
  const invoke = file => buildSpawnInvocation(file, 's', [], 'win32');
  for (const file of ['x.cmd', 'claude.bat', 'claude.ps1']) expect(() => invoke(file)).toThrow('Unsupported');
  const original = fs.readFileSync(shim);
  fs.writeFileSync(shim, '@echo arbitrary wrapper');
  expect(() => invoke(shim)).toThrow('Unsupported');
  fs.writeFileSync(shim, original);
  for (const pkg of [
    { name: 'other', bin: { claude: 'cli.js' } },
    { name: '@anthropic-ai/claude-code', bin: { claude: '../other.js' } },
    { name: '@anthropic-ai/claude-code', bin: { claude: 'other.js' } },
  ]) {
    fs.writeFileSync(manifest, JSON.stringify(pkg));
    expect(() => invoke(shim)).toThrow('Unsupported');
  }
  fs.writeFileSync(manifest, 'not JSON');
  expect(() => invoke(shim)).toThrow('Unsupported');
  fs.renameSync(entry, path.join(path.dirname(entry), 'other.js'));
  fs.writeFileSync(manifest, JSON.stringify({ name: '@anthropic-ai/claude-code', bin: { claude: 'other.js' } }));
  expect(() => invoke(shim)).toThrow('Unsupported');
});

test('rejects a package directory redirected outside the npm installation', () => {
  const { pkg, shim } = installShim();
  const outside = path.join(root, 'external');
  fs.renameSync(pkg, outside);
  fs.symlinkSync(outside, pkg, 'junction');
  expect(() => buildSpawnInvocation(shim, 's', args, 'win32')).toThrow('Unsupported');
});
