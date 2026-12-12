'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BUNDLED_PROFILES_DIR, getBundledProfiles, syncProfiles } = require('../sync-profiles');
const { readManifest, readJson, writeJson } = require('../config');
const { digest } = require('../storage');

let tmpDir, dir, manifest;
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-switch-sync-'));
  dir = path.join(tmpDir, 'profiles');
  manifest = path.join(tmpDir, 'profiles.manifest.json');
});
afterEach(() => fs.rmSync(tmpDir, { recursive: true }));

test('all bundled profiles have unique names and string env values', () => {
  const names = getBundledProfiles();
  expect(names.length).toBeGreaterThan(0);
  expect(new Set(names).size).toBe(names.length);
  for (const name of names) {
    expect(name).not.toMatch(/\.json$/);
    const profile = readJson(path.join(BUNDLED_PROFILES_DIR, `${name}.json`));
    for (const value of Object.values(profile.env)) expect(typeof value).toBe('string');
  }
});

test('sync creates profiles and manifest; repeat sync leaves files alone', () => {
  const bundled = getBundledProfiles();
  expect(syncProfiles(tmpDir)).toEqual(bundled);
  for (const name of bundled) {
    expect(readJson(path.join(dir, `${name}.json`))).toEqual(readJson(path.join(BUNDLED_PROFILES_DIR, `${name}.json`)));
  }
  expect(readManifest(tmpDir)).toEqual(bundled);
  const spy = jest.spyOn(fs, 'renameSync');
  try {
    syncProfiles(tmpDir);
    expect(spy.mock.calls.filter(([, file]) => file !== manifest)).toEqual([]);
  } finally { spy.mockRestore(); }
});

test('only replace a stale profile when the stored digest proves ownership', () => {
  const probe = getBundledProfiles()[0];
  fs.mkdirSync(dir);
  const file = path.join(dir, `${probe}.json`);
  const old = '{"outdated":true}';
  fs.writeFileSync(file, old);
  expect(syncProfiles(tmpDir)).not.toContain(probe);
  expect(fs.readFileSync(file, 'utf8')).toBe(old);
  writeJson(manifest, { version: 2, profiles: { [probe]: digest(old) } });
  expect(syncProfiles(tmpDir)).toContain(probe);
  expect(readJson(file)).toEqual(readJson(path.join(BUNDLED_PROFILES_DIR, `${probe}.json`)));
  writeJson(file, { model: 'user' });
  expect(syncProfiles(tmpDir)).not.toContain(probe);
  expect(readJson(file).model).toBe('user');
});

test('preserves custom profiles not in manifest', () => {
  const file = path.join(dir, 'custom.json');
  writeJson(file, { model: 'custom' });
  syncProfiles(tmpDir);
  expect(readJson(file)).toEqual({ model: 'custom' });
});

test('legacy retired profiles are retained but no longer managed', () => {
  const file = path.join(dir, 'retired.json');
  writeJson(file, { model: 'custom' });
  writeJson(manifest, ['retired']);
  syncProfiles(tmpDir);
  expect(readJson(file)).toEqual({ model: 'custom' });
  expect(readManifest(tmpDir)).not.toContain('retired');
});

test.each(['{not json', '["../private"]'])('heals bad manifest without deleting content: %s', raw => {
  const file = path.join(tmpDir, 'private.json');
  writeJson(file, { intact: true });
  fs.writeFileSync(manifest, raw);
  expect(syncProfiles(tmpDir)).toEqual(getBundledProfiles());
  expect(readManifest(tmpDir)).toEqual(getBundledProfiles());
  expect(readJson(file)).toEqual({ intact: true });
});
