'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { applyProfile } = require('../commands/use');

let tmpDir;
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-switch-use-'));
  const ccDir = path.join(tmpDir, 'cc');
  fs.mkdirSync(path.join(ccDir, 'profiles'), { recursive: true });
  fs.writeFileSync(path.join(ccDir, 'private.json'), JSON.stringify({
    ANTHROPIC_AUTH_TOKEN: 'sk-test',
    ANTHROPIC_BASE_URL: 'https://api.test',
  }), 'utf8');
  fs.writeFileSync(path.join(ccDir, 'base.json'), JSON.stringify({
    env: { CLAUDE_CODE_ATTRIBUTION_HEADER: '0' },
    permissions: { allow: [] },
    language: 'Chinese',
  }), 'utf8');
  fs.writeFileSync(path.join(ccDir, 'profiles', 'sonnet.json'), JSON.stringify({ model: 'sonnet' }), 'utf8');
  fs.writeFileSync(path.join(ccDir, 'profiles', 'glm.json'), JSON.stringify({
    model: 'sonnet',
    env: { ANTHROPIC_MODEL: 'glm-5.1' },
  }), 'utf8');
  fs.writeFileSync(path.join(ccDir, 'profiles', 'high.json'), JSON.stringify({
    model: 'sonnet',
    effortLevel: 'high',
  }), 'utf8');
  fs.writeFileSync(path.join(ccDir, 'state.json'), JSON.stringify({}), 'utf8');
});
afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true });
});

function quiet() {
  return { warn: jest.spyOn(console, 'warn').mockImplementation(() => {}), error: jest.spyOn(console, 'error').mockImplementation(() => {}) };
}

function read(settingsPath) {
  return JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
}

function write(settingsPath, data) {
  fs.writeFileSync(settingsPath, JSON.stringify(data), 'utf8');
}

test('applyProfile writes top-level settings from the profile and drops them when the next profile omits them', () => {
  const settingsPath = path.join(tmpDir, 'settings.json');
  const ccDir = path.join(tmpDir, 'cc');
  const logs = quiet();
  try {
    applyProfile('high', settingsPath, ccDir);
    // base.json 的非模型字段仍需 --apply-template。
    expect(read(settingsPath)).toMatchObject({ effortLevel: 'high' });
    expect(read(settingsPath).language).toBeUndefined();
    expect(read(settingsPath).permissions).toBeUndefined();
    applyProfile('high', settingsPath, ccDir, { applyTemplate: true });
    expect(read(settingsPath)).toMatchObject({ effortLevel: 'high', language: 'Chinese' });
    applyProfile('sonnet', settingsPath, ccDir);
    expect(read(settingsPath).effortLevel).toBeUndefined();
    expect(logs.warn).not.toHaveBeenCalled();
  } finally {
    logs.warn.mockRestore();
    logs.error.mockRestore();
  }
});

test('applyProfile treats env keys declared by the profile like its other settings', () => {
  const settingsPath = path.join(tmpDir, 'settings.json');
  const ccDir = path.join(tmpDir, 'cc');
  fs.writeFileSync(path.join(ccDir, 'profiles', 'tuned.json'), JSON.stringify({
    env: { ANTHROPIC_MODEL: 'tuned', ENABLE_TOOL_SEARCH: true },
  }), 'utf8');
  const logs = quiet();
  const toolSearch = () => read(settingsPath).env.ENABLE_TOOL_SEARCH;
  try {
    applyProfile('tuned', settingsPath, ccDir);
    expect(toolSearch()).toBe('true');
    // base.json 的非受管 env 仍需 --apply-template。
    expect(read(settingsPath).env.CLAUDE_CODE_ATTRIBUTION_HEADER).toBeUndefined();
    applyProfile('sonnet', settingsPath, ccDir);
    expect(toolSearch()).toBeUndefined();
    applyProfile('tuned', settingsPath, ccDir);
    write(settingsPath, { ...read(settingsPath), env: { ...read(settingsPath).env, ENABLE_TOOL_SEARCH: 'false' } });
    applyProfile('sonnet', settingsPath, ccDir);
    expect(toolSearch()).toBe('false');
    expect(logs.warn.mock.calls.flat().join(' ')).toContain('ENABLE_TOOL_SEARCH');
  } finally {
    logs.warn.mockRestore();
    logs.error.mockRestore();
  }
});

test('applyProfile keeps a user-edited profile setting that the next profile does not set', () => {
  const settingsPath = path.join(tmpDir, 'settings.json');
  const ccDir = path.join(tmpDir, 'cc');
  const logs = quiet();
  try {
    applyProfile('high', settingsPath, ccDir);
    write(settingsPath, { ...read(settingsPath), effortLevel: 'max' });
    applyProfile('sonnet', settingsPath, ccDir);
    const settings = read(settingsPath);
    expect(settings.effortLevel).toBe('max');
    expect(logs.warn.mock.calls.flat().join(' ')).toContain('effortLevel');
    // 用户改过的值不再受管，之后的切换也不会清除它。
    expect(settings._ccSwitchManaged.top).toEqual({ model: expect.any(String) });
    applyProfile('high', settingsPath, ccDir);
    expect(read(settingsPath).effortLevel).toBe('high');
  } finally {
    logs.warn.mockRestore();
    logs.error.mockRestore();
  }
});

test('applyProfile writes merged settings.json', () => {
  const settingsPath = path.join(tmpDir, 'settings.json');
  const ccDir = path.join(tmpDir, 'cc');
  applyProfile('sonnet', settingsPath, ccDir);
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  expect(settings.model).toBe('sonnet');
  expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-test');
  expect(settings.env.ANTHROPIC_BASE_URL).toBe('https://api.test');
  expect(settings.env.CLAUDE_CODE_ATTRIBUTION_HEADER).toBeUndefined();
  expect(settings.permissions).toBeUndefined();
});

test('applyProfile glm sets model env vars', () => {
  const settingsPath = path.join(tmpDir, 'settings.json');
  applyProfile('glm', settingsPath, path.join(tmpDir, 'cc'));
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  expect(settings.env.ANTHROPIC_MODEL).toBe('glm-5.1');
  expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-test');
});

test('applyProfile creates target directory if missing', () => {
  const settingsPath = path.join(tmpDir, 'nested', 'dir', 'settings.json');
  applyProfile('sonnet', settingsPath, path.join(tmpDir, 'cc'));
  expect(fs.existsSync(settingsPath)).toBe(true);
});

test('applyProfile updates state.json with active profile name', () => {
  applyProfile('glm', path.join(tmpDir, 'settings.json'), path.join(tmpDir, 'cc'));
  const state = JSON.parse(fs.readFileSync(path.join(tmpDir, 'cc', 'state.json'), 'utf8'));
  expect(state.activeProfile).toBe('glm');
});

test('applyProfile with recordState:false leaves state.json untouched', () => {
  const ccDir = path.join(tmpDir, 'cc');
  applyProfile('glm', path.join(tmpDir, 'settings.local.json'), ccDir, { recordState: false });
  const state = JSON.parse(fs.readFileSync(path.join(ccDir, 'state.json'), 'utf8'));
  expect(state).toEqual({});
});

test('applyProfile records profile name in settings metadata', () => {
  const settingsPath = path.join(tmpDir, 'settings.json');
  applyProfile('glm', settingsPath, path.join(tmpDir, 'cc'));
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  expect(settings._ccSwitchProfile).toBe('glm');
});

test('applyProfile records profile name for local targets too', () => {
  const settingsPath = path.join(tmpDir, 'settings.local.json');
  applyProfile('glm', settingsPath, path.join(tmpDir, 'cc'), { recordState: false });
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  expect(settings._ccSwitchProfile).toBe('glm');
});
