'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { readJson, writeJson } = require('../storage');
const { setupConfig } = require('../commands/init');
const cli = require.resolve('../../bin/cli');
const token = 'dummy-only-not-a-real-secret';
let home, cwd, env, config, globalFile, local;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-cli-'));
  cwd = path.join(home, 'project');
  fs.mkdirSync(cwd);
  config = path.join(home, '.cc-switch');
  globalFile = path.join(home, '.claude', 'settings.json');
  local = path.join(cwd, '.claude', 'settings.local.json');
  env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, TMP: home, TEMP: home, TMPDIR: home,
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  if (process.platform === 'win32') Object.assign(env, { SystemRoot: process.env.SystemRoot, PATHEXT: process.env.PATHEXT });
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function run(args, input = '') {
  const result = spawnSync(process.execPath, [cli, ...args], { env, cwd, input, encoding: 'utf8', timeout: 5000 });
  if (result.error) throw result.error;
  expect(result.stdout + result.stderr).not.toContain(token);
  return result;
}
function git(...args) {
  const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || 'Git invocation failed');
}
function init() { setupConfig(token, 'https://example.invalid', config); }

test('init handles EOF, piped answers, cancellation, and an actual quick-start profile', () => {
  expect(run(['init'], `${token}\n`).status).toBe(1);
  expect(fs.existsSync(path.join(config, 'private.json'))).toBe(false);
  expect(run(['init'], `${token}\nfile:///invalid\n`).status).toBe(1);
  const result = run(['init'], `${token}\n\n`);
  expect(result.status).toBe(0);
  expect(readJson(path.join(config, 'private.json')).ANTHROPIC_AUTH_TOKEN).toBe(token);
  expect(run(['init'], 'n\n').status).toBe(2);
  expect(run(['use', result.stdout.match(/cc-switch use (\S+)/)[1]]).status).toBe(0);
  expect(readJson(globalFile).permissions).toBeUndefined();
});

test('default switches preserve unrelated fields and permissions, remove proven stale keys and back up', () => {
  init();
  const existing = { hooks: { test: [] }, permissions: { deny: ['Bash'] }, env: { CUSTOM: '1' } };
  writeJson(globalFile, existing);
  writeJson(path.join(config, 'base.json'), { language: 'Chinese', permissions: { allow: ['Write'] } });
  expect(run(['use', 'kimi']).status).toBe(0);
  expect(readJson(globalFile)).toMatchObject(existing);
  expect(readJson(globalFile).env.CLAUDE_CODE_SUBAGENT_MODEL).toBeDefined();
  const backups = path.join(config, 'backups');
  const backup = path.join(backups, fs.readdirSync(backups)[0]);
  expect(readJson(backup)).toEqual(existing);
  if (process.platform !== 'win32') {
    for (const file of [globalFile, backup]) expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  }
  expect(run(['use', 'glm']).status).toBe(0);
  expect(readJson(globalFile).env.CLAUDE_CODE_SUBAGENT_MODEL).toBeUndefined();
  expect(readJson(globalFile).language).toBeUndefined();
  expect(run(['use', 'glm', '--apply-template']).status).toBe(0);
  expect(readJson(globalFile).language).toBe('Chinese');
});

test('switches apply the settings written in a profile and clean them up later', () => {
  init();
  writeJson(path.join(config, 'profiles', 'custom.json'), {
    effortLevel: 'high',
    env: { ANTHROPIC_MODEL: 'custom-model', ENABLE_TOOL_SEARCH: true },
  });
  const preview = JSON.parse(run(['env', '--print', 'custom']).stdout);
  expect(preview.effortLevel).toBe('high');
  expect(preview.env.ENABLE_TOOL_SEARCH).toBe('***'); // 清单之外的 env 值在预览中脱敏
  expect(run(['use', 'custom']).status).toBe(0);
  expect(readJson(globalFile).effortLevel).toBe('high');
  expect(readJson(globalFile).env.ENABLE_TOOL_SEARCH).toBe('true');
  expect(readJson(globalFile).language).toBeUndefined();
  // kimi 是不含 effortLevel 的内置 profile；glm 自身声明了 effortLevel，会写入该字段。
  expect(run(['use', 'kimi']).status).toBe(0);
  expect(readJson(globalFile).effortLevel).toBeUndefined();
  expect(readJson(globalFile).env.ENABLE_TOOL_SEARCH).toBeUndefined();
  expect(run(['use', 'custom']).status).toBe(0);
  writeJson(globalFile, { ...readJson(globalFile), effortLevel: 'max' });
  const switched = run(['use', 'kimi']);
  expect(switched.stderr).toContain('effortLevel');
  expect(readJson(globalFile).effortLevel).toBe('max');
});

test('preserves manual overrides, warns about lower layers and reports mixed settings', () => {
  init();
  expect(run(['use', 'kimi']).status).toBe(0);
  const current = readJson(globalFile);
  current.env.CLAUDE_CODE_SUBAGENT_MODEL = 'manual';
  writeJson(globalFile, current);
  const result = run(['use', 'glm']);
  expect(result.stderr).toContain('CLAUDE_CODE_SUBAGENT_MODEL');
  expect(readJson(globalFile).env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('manual');
  expect(run(['status']).stdout).toContain('(modified)');
  const switched = run(['local', 'gpt']);
  expect(switched.status).toBe(0);
  expect(switched.stderr).toContain('CLAUDE_CODE_SUBAGENT_MODEL');
  expect(run(['status']).stdout).toContain('(mixed)');
  expect(readJson(path.join(config, 'state.json')).activeProfile).toBe('glm');
});

test('local rejects a linked settings directory before writing secrets', () => {
  init();
  const target = path.join(home, 'linked');
  fs.mkdirSync(target);
  fs.symlinkSync(target, path.dirname(local), 'junction');
  expect(run(['local', 'glm']).status).toBe(1);
  expect(fs.readdirSync(target)).toEqual([]);
});

test('local refuses unignored and tracked targets and leaves global state untouched', () => {
  init();
  git('init', '--quiet');
  expect(run(['local', 'glm']).status).toBe(1);
  expect(fs.existsSync(local)).toBe(false);
  fs.writeFileSync(path.join(cwd, '.gitignore'), '.claude/settings.local.json\n');
  expect(run(['use', 'glm', '--local']).status).toBe(0);
  expect(readJson(local)._ccSwitchProfile).toBe('glm');
  expect(fs.existsSync(path.join(config, 'state.json'))).toBe(false);
  writeJson(local, { protected: true });
  git('add', '-f', '--', '.claude/settings.local.json');
  expect(run(['local', 'kimi']).status).toBe(1);
  expect(readJson(local)).toEqual({ protected: true });
});

test('invalid inputs, busy locks and malformed files never overwrite existing settings or leak tokens', () => {
  init();
  writeJson(globalFile, { original: true });
  for (const args of [['use', 'glm', 'local'], ['edit', 'glm', '--base'], ['edit', '--base', '--private'],
    ['remove', '../private'], ['use', '../base'], ['env', '--invalid', 'glm']]) {
    expect(run(args).status).toBe(1);
  }
  const lock = path.join(config, '.write-lock');
  fs.mkdirSync(lock);
  expect(run(['use', 'glm']).stderr).toMatch(/busy/);
  fs.rmdirSync(lock);
  fs.writeFileSync(path.join(config, 'private.json'), `{"value":"${token}" invalid}`);
  expect(run(['use', 'glm']).stderr).toContain('Failed to parse');
  expect(readJson(globalFile)).toEqual({ original: true });
});

test('status/list prefer actual settings, tolerate invalid state and flag a removed snapshot', () => {
  init();
  const state = path.join(config, 'state.json');
  fs.mkdirSync(state);
  writeJson(path.join(config, 'profiles', 'custom.json'), { model: 'demo' });
  const result = run(['use', 'custom']);
  expect(result.status).toBe(0);
  expect(result.stderr).toMatch(/cache/);
  fs.rmdirSync(state);
  fs.writeFileSync(state, '{bad');
  writeJson(local, { permissions: {} });
  expect(run(['list']).stdout).toContain('* custom');
  expect(run(['status']).stdout).toContain('demo');
  expect(run(['remove', 'custom']).status).toBe(0);
  for (const cmd of ['status', 'list']) expect(run([cmd]).stdout).toContain('custom (removed)');
});

test('editor with arguments receives the file path, nonzero status fails', () => {
  init();
  const helper = path.join(home, 'mock editor.cjs');
  fs.writeFileSync(helper, `process.exitCode = process.argv[2] === '--wait' && process.argv[3].endsWith('glm.json') ? 0 : 3;`);
  env.VISUAL = `"${process.execPath}" "${helper}" --wait`;
  expect(run(['edit', 'glm']).status).toBe(0);
  expect(run(['edit', 'kimi']).status).toBe(1);
});

test('env preview and passthrough work through Commander without reading or writing real credentials', () => {
  init();
  const preview = run(['env', '--print', 'glm']);
  expect(preview.status).toBe(0);
  expect(JSON.parse(preview.stdout).env.ANTHROPIC_AUTH_TOKEN).toBe('***');
  const folder = path.join(home, 'mock bin');
  const mock = `const fs = require('fs');
    const [flag, file, ...args] = process.argv.slice(2);
    console.log(JSON.stringify({flag, file, args, ok: fs.existsSync(file)}));
    process.exitCode = 17;`;
  if (process.platform === 'win32') {
    const pkg = path.join(folder, 'node_modules', '@anthropic-ai', 'claude-code');
    writeJson(path.join(pkg, 'package.json'), { name: '@anthropic-ai/claude-code', bin: { claude: 'cli.js' } });
    fs.writeFileSync(path.join(pkg, 'cli.js'), mock);
    env.CC_SWITCH_CLAUDE = path.join(folder, 'claude.cmd');
    fs.writeFileSync(env.CC_SWITCH_CLAUDE, 'node "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');
  } else {
    fs.mkdirSync(folder);
    env.CC_SWITCH_CLAUDE = path.join(folder, 'claude');
    fs.writeFileSync(env.CC_SWITCH_CLAUDE, '#!/usr/bin/env node\n' + mock, { mode: 0o700 });
  }
  const args = ['--print', 'hello world', 'say "hi"', '', '%PATH%', '中文'];
  for (const separator of [[], ['--']]) {
    const result = run(['env', 'glm', ...separator, ...args]);
    if (result.status !== 17) throw new Error(`Exit ${result.status}: ${result.stderr}`);
    const actual = JSON.parse(result.stdout);
    expect(actual).toMatchObject({ flag: '--settings', ok: true, args });
    expect(fs.existsSync(actual.file)).toBe(false);
  }
  expect(fs.existsSync(globalFile)).toBe(false);
  expect(fs.existsSync(path.join(config, 'state.json'))).toBe(false);
});

test('sync alone creates no credentials, use explains missing initialization', () => {
  expect(run(['sync']).status).toBe(0);
  expect(run(['use', 'glm']).stderr).toContain('cc-switch init');
  expect(fs.existsSync(globalFile)).toBe(false);
});
