'use strict';
const { digest } = require('../storage');
const {
  deepMerge, buildSettings, validateSettings, modelSettings, buildManaged, cleanManaged, isManagedModified,
} = require('../merge');

test('deepMerge combines disjoint objects', () => {
  expect(deepMerge({ a: 1 }, { b: 2 })).toEqual({ a: 1, b: 2 });
});

test('deepMerge override value wins', () => {
  expect(deepMerge({ a: 1 }, { a: 2 })).toEqual({ a: 2 });
});

test('deepMerge merges nested env objects key-by-key', () => {
  const base = { env: { FOO: 'base', BAR: 'base' } };
  const override = { env: { FOO: 'new' } };
  expect(deepMerge(base, override)).toEqual({ env: { FOO: 'new', BAR: 'base' } });
});

test('deepMerge does not mutate inputs', () => {
  const base = { a: 1 };
  const override = { b: 2 };
  deepMerge(base, override);
  expect(base).toEqual({ a: 1 });
});

test('buildSettings merges base + profile and injects private values', () => {
  const base = { env: { ATTR: '0' }, permissions: { allow: [] } };
  const profile = { model: 'opus', env: { ANTHROPIC_MODEL: 'opus-x' } };
  const priv = { ANTHROPIC_AUTH_TOKEN: 'sk-test', ANTHROPIC_BASE_URL: 'https://api.test' };
  const result = buildSettings(base, profile, priv);
  expect(result.model).toBe('opus');
  expect(result.env.ANTHROPIC_MODEL).toBe('opus-x');
  expect(result.env.ATTR).toBe('0');
  expect(result.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-test');
  expect(result.env.ANTHROPIC_BASE_URL).toBe('https://api.test');
  expect(result.permissions).toEqual({ allow: [] });
});

test('buildSettings injects private into env even when profile has no env', () => {
  const base = { env: { ATTR: '0' } };
  const profile = { model: 'sonnet' };
  const priv = { ANTHROPIC_AUTH_TOKEN: 'sk-x', ANTHROPIC_BASE_URL: 'https://x' };
  const result = buildSettings(base, profile, priv);
  expect(result.env.ATTR).toBe('0');
  expect(result.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-x');
  expect(result.env.ANTHROPIC_BASE_URL).toBe('https://x');
});

test('buildSettings keeps profile ANTHROPIC_AUTH_TOKEN and ANTHROPIC_BASE_URL when present', () => {
  const base = { env: { ATTR: '0' } };
  const profile = {
    model: 'custom',
    env: {
      ANTHROPIC_AUTH_TOKEN: 'profile-token',
      ANTHROPIC_BASE_URL: 'https://profile.api',
    },
  };
  const priv = {
    ANTHROPIC_AUTH_TOKEN: 'private-token',
    ANTHROPIC_BASE_URL: 'https://private.api',
  };
  const result = buildSettings(base, profile, priv);
  expect(result.model).toBe('custom');
  expect(result.env.ANTHROPIC_AUTH_TOKEN).toBe('profile-token');
  expect(result.env.ANTHROPIC_BASE_URL).toBe('https://profile.api');
  expect(result.env.ATTR).toBe('0');
});

test('buildSettings falls back to private values when profile omits tokens', () => {
  const base = { env: { ATTR: '0' } };
  const profile = { model: 'sonnet' };
  const priv = {
    ANTHROPIC_AUTH_TOKEN: 'private-token',
    ANTHROPIC_BASE_URL: 'https://private.api',
  };
  const result = buildSettings(base, profile, priv);
  expect(result.model).toBe('sonnet');
  expect(result.env.ANTHROPIC_AUTH_TOKEN).toBe('private-token');
  expect(result.env.ANTHROPIC_BASE_URL).toBe('https://private.api');
  expect(result.env.ATTR).toBe('0');
});

test('validateSettings reports offending env key and rejects invalid keys or NUL bytes', () => {
  expect(() => validateSettings({ env: { ENABLE_TOOL_SEARCH: true } }, 'qwen.json'))
    .toThrow('Invalid env entry "ENABLE_TOOL_SEARCH" in qwen.json: expected string, got boolean');
  expect(() => validateSettings({ env: { 'A=B': '1' } }, 'qwen.json'))
    .toThrow('Invalid env key in qwen.json');
  expect(() => validateSettings({ env: { '': '1' } }, 'qwen.json'))
    .toThrow('Invalid env key in qwen.json');
  expect(() => validateSettings({ env: { SECRET: 'abc\0def' } }, 'qwen.json'))
    .toThrow('Invalid env entry "SECRET" in qwen.json: NUL byte is not allowed');
});

describe('profile-level settings', () => {
  const profile = {
    model: 'opus',
    env: { ANTHROPIC_MODEL: 'opus-x', EXTRA: '1' },
    effortLevel: 'high',
    _ccSwitchProfile: 'spoof',
  };
  const merged = buildSettings(
    { env: { ATTR: '0' }, permissions: { allow: [] }, effortLevel: 'low' },
    profile,
    { ANTHROPIC_AUTH_TOKEN: 'sk-x', ANTHROPIC_BASE_URL: 'https://x' },
  );
  const credentials = { ANTHROPIC_AUTH_TOKEN: 'sk-x', ANTHROPIC_BASE_URL: 'https://x' };

  const priv = { ANTHROPIC_AUTH_TOKEN: 'sk-x', ANTHROPIC_BASE_URL: 'https://x' };

  test('modelSettings adds only the settings written in the profile itself', () => {
    // base.json 的非模型字段、非受管 env 和元数据键都不写入。
    expect(modelSettings(merged, profile)).toEqual({
      env: { ANTHROPIC_MODEL: 'opus-x', EXTRA: '1', ...credentials },
      model: 'opus',
      effortLevel: 'high',
    });
    const envOnly = { env: { ANTHROPIC_MODEL: 'opus-x' } };
    expect(modelSettings(buildSettings({}, envOnly, priv), envOnly)).toEqual({ env: { ANTHROPIC_MODEL: 'opus-x', ...credentials } });
    // profile 写了 base.json 中已有的非受管键时，写入的是 profile 的值。
    const override = { env: { ATTR: '1' } };
    expect(modelSettings(buildSettings({ env: { ATTR: '0' } }, override, priv), override)).toEqual({ env: { ATTR: '1', ...credentials } });
  });

  test('modelSettings rejects unsafe keys from the profile', () => {
    expect(() => modelSettings(merged, { hooks: JSON.parse('{"__proto__":{"x":1}}') })).toThrow('Unsafe configuration key');
  });

  test('managed record tracks env and profile-level fields per leaf, without credentials', () => {
    const patch = { ...modelSettings(merged, profile), hooks: { Stop: [{ hooks: ['a'] }], PreToolUse: [] } };
    const managed = buildManaged(patch);
    expect(managed.env).toEqual({ ANTHROPIC_MODEL: digest('opus-x'), EXTRA: digest('1') });
    expect(managed.top).toEqual({
      model: digest('opus'),
      effortLevel: digest('high'),
      hooks: { Stop: digest('[{"hooks":["a"]}]'), PreToolUse: digest('[]') },
    });
    expect(isManagedModified(patch, managed)).toBe(false);
    expect(isManagedModified({ ...patch, effortLevel: 'low' }, managed)).toBe(true);
    expect(isManagedModified({ ...patch, hooks: { Stop: [{ hooks: ['a'] }], PreToolUse: [] }, extra: 1 }, managed)).toBe(false);
    const { model, ...withoutModel } = patch;
    expect(isManagedModified(withoutModel, managed)).toBe(true);
  });

  test('cleanManaged removes unmodified fields and reports the ones edited by the user', () => {
    const patch = { ...modelSettings(merged, profile), hooks: { Stop: ['a'], PreToolUse: ['b'] } };
    const current = {
      ...patch,
      effortLevel: 'max',
      hooks: { Stop: ['a'], PreToolUse: ['mine'] },
      env: { ...patch.env, EXTRA: '2', CUSTOM: '1' },
      permissions: {},
    };
    expect(cleanManaged(current, buildManaged(patch))).toEqual({ env: ['EXTRA'], top: [['effortLevel'], ['hooks', 'PreToolUse']] });
    expect(current).toEqual({
      effortLevel: 'max',
      hooks: { PreToolUse: ['mine'] },
      env: { ...credentials, EXTRA: '2', CUSTOM: '1' },
      permissions: {},
    });
  });

  test('cleanManaged removes an emptied parent and leaves untracked settings alone', () => {
    const current = { env: { USER_KEY: '1' }, statusLine: { type: 'command' }, effortLevel: 'user', permissions: { deny: [] } };
    expect(cleanManaged(current, buildManaged({ env: {}, statusLine: { type: 'command' } }))).toEqual({ env: [], top: [] });
    expect(current).toEqual({ env: { USER_KEY: '1' }, effortLevel: 'user', permissions: { deny: [] } });
  });

  test('legacy flat managed records still clean and detect changes', () => {
    const legacy = { ANTHROPIC_MODEL: digest('glm-x'), model: digest('sonnet') };
    const current = { env: { ANTHROPIC_MODEL: 'glm-x', CUSTOM: '1' }, model: 'sonnet', effortLevel: 'high' };
    expect(cleanManaged(current, legacy)).toEqual({ env: [], top: [] });
    expect(current).toEqual({ env: { CUSTOM: '1' }, effortLevel: 'high' });
    const intact = { env: { ANTHROPIC_MODEL: 'glm-x' }, model: 'sonnet' };
    expect(isManagedModified(intact, legacy)).toBe(false);
    expect(isManagedModified({ ...intact, model: 'opus' }, legacy)).toBe(true);
    // 旧版从不写非受管 env，这类记录不能证明字段出自工具。
    const untracked = { env: { EXTRA: '1' } };
    expect(cleanManaged(untracked, { EXTRA: digest('1') })).toEqual({ env: [], top: [] });
    expect(untracked.env.EXTRA).toBe('1');
  });
});
