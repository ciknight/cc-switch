'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { withLock, readJson, writeJson } = require('../storage');
const { buildSettings } = require('../merge');
const { validateProfileName } = require('../paths');

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-store-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

test('reuse does not mutate base or profile or leak previous credentials', () => {
  const env = Object.freeze({ OTHER: '1' });
  for (const [base, profile] of [[{ env }, {}], [{}, { env }]]) {
    for (const token of ['first', 'second']) {
      const result = buildSettings(base, profile, { ANTHROPIC_AUTH_TOKEN: token, ANTHROPIC_BASE_URL: 'https://x' });
      expect(result.env.ANTHROPIC_AUTH_TOKEN).toBe(token);
      expect(env).toEqual({ OTHER: '1' });
    }
  }
});

test('rejects partial cross-endpoint credentials and invalid structures', () => {
  const priv = { ANTHROPIC_AUTH_TOKEN: 'dummy', ANTHROPIC_BASE_URL: 'https://one.test' };
  const override = { env: { ANTHROPIC_BASE_URL: 'https://other.test' } };
  expect(() => buildSettings({}, override, priv)).toThrow(/explicit/);
  expect(() => buildSettings(override, {}, priv)).toThrow(/explicit/);
  expect(buildSettings({}, { env: { ANTHROPIC_BASE_URL: 'https://one.test/' } }, priv).env.ANTHROPIC_AUTH_TOKEN).toBe('dummy');
  for (const profile of [null, [], { env: [] }, { env: { A: 1 } }, { model: {} }]) {
    expect(() => buildSettings({}, profile, priv)).toThrow();
  }
});

test('rejects invalid profile names on all platforms', () => {
  for (const name of ['', '..', '../x', 'a/b', 'a\\b', 'NUL', 'com1.test', 'a.', 2]) {
    expect(() => validateProfileName(name)).toThrow(/Invalid profile/);
  }
  expect(validateProfileName('我的模型-2.1')).toBe('我的模型-2.1');
});

test('exclusive writer lock releases on error and prevents overlap', () => {
  expect(() => withLock(dir, () => withLock(dir, () => {}))).toThrow(/busy/);
  expect(withLock(dir, () => 42)).toBe(42);
});

test('failed replacement leaves original intact and no temporary files', () => {
  const file = path.join(dir, 'private.json');
  writeJson(file, { old: true });
  const rename = jest.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('disk error'); });
  try { expect(() => writeJson(file, {})).toThrow('disk error'); } finally { rename.mockRestore(); }
  expect(readJson(file)).toEqual({ old: true });
  expect(fs.readdirSync(dir)).toEqual(['private.json']);
  if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
});
