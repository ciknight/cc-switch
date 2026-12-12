'use strict';
const fs = require('fs');
const path = require('path');
const { getCCSwitchDir, getProfilesDir, validateProfileName, profilePath } = require('./paths');
const { assertPath, readJson, writeJson } = require('./storage');
const { object, validateSettings, buildSettings } = require('./merge');

function readState(dir = getCCSwitchDir()) {
  const file = path.join(dir, 'state.json');
  try {
    if (!assertPath(file)) return {};
    const state = readJson(file);
    if (!object(state)) throw new Error('Invalid state');
    if (state.activeProfile !== undefined) validateProfileName(state.activeProfile);
    return state;
  } catch {
    console.warn('Ignoring unreadable state.json; using settings metadata.');
    return {};
  }
}

function writeState(data, dir = getCCSwitchDir()) {
  writeJson(path.join(dir, 'state.json'), data);
}

function readManifestData(dir = getCCSwitchDir()) {
  const file = path.join(dir, 'profiles.manifest.json');
  if (!assertPath(file)) return { names: [], hashes: new Map() };
  const data = readJson(file);
  if (Array.isArray(data)) return { names: data.map(validateProfileName), hashes: new Map() };
  if (!object(data) || data.version !== 2 || !object(data.profiles)) throw new Error('Invalid profile manifest');
  const hashes = new Map(Object.entries(data.profiles));
  for (const [name, hash] of hashes) {
    validateProfileName(name);
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid profile digest');
  }
  return { names: [...hashes.keys()], hashes };
}

function readManifest(dir) { return readManifestData(dir).names; }

function listProfiles(dir = getProfilesDir()) {
  if (!assertPath(dir, true)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(f => f.isFile() && f.name.endsWith('.json'))
    .map(f => f.name.slice(0, -5)).sort();
}

function profileExists(name, dir = getProfilesDir()) {
  const file = profilePath(dir, name);
  assertPath(dir, true);
  return !!assertPath(file);
}

function isBuiltIn(name, dir) {
  return readManifest(dir).some(entry => entry.toLowerCase() === name.toLowerCase());
}

function readSettings(file) {
  const data = readJson(file);
  // 兼容旧版 Kimi 模板及由它生成的 settings。
  if (object(data?.env) && Number.isSafeInteger(data.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW)) {
    data.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(data.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
  }
  return validateSettings(data, file);
}

function loadSettings(dir, name) {
  validateProfileName(name);
  assertPath(dir, true);
  const base = path.join(dir, 'base.json');
  const priv = path.join(dir, 'private.json');
  for (const file of [base, priv]) {
    if (!assertPath(file)) throw new Error(`${path.basename(file)} not found. Run \`cc-switch init\` first.`);
  }
  const profiles = path.join(dir, 'profiles');
  if (!profileExists(name, profiles)) {
    throw new Error(`profile "${name}" not found. Available profiles: ${listProfiles(profiles).join(', ') || '(none)'}`);
  }
  return buildSettings(readSettings(base), readSettings(profilePath(profiles, name)), readJson(priv));
}

module.exports = {
  readJson, writeJson, readState, writeState, readManifest, readManifestData,
  listProfiles, profileExists, isBuiltIn, readSettings, loadSettings,
};
