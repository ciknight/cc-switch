'use strict';
const path = require('path');
const { getCCSwitchDir, profilePath, validateProfileName } = require('./paths');
const { listProfiles, readManifestData, readSettings } = require('./config');
const { assertPath, ensureDir, readText, writeJson, digest, withLock } = require('./storage');

const BUNDLED_PROFILES_DIR = path.join(__dirname, '..', 'profiles');

function getBundledProfiles() {
  return listProfiles(BUNDLED_PROFILES_DIR).map(validateProfileName);
}

function syncProfiles(targetDir) {
  return withLock(targetDir, () => syncLocked(targetDir));
}

// init 已持有同一把锁。先校验完整预置集合，再执行任何更新。
function syncLocked(targetDir) {
  const dir = path.join(targetDir, 'profiles');
  ensureDir(dir);
  const bundled = getBundledProfiles().map(name => {
    const data = readSettings(profilePath(BUNDLED_PROFILES_DIR, name));
    return { name, data, hash: digest(JSON.stringify(data, null, 2) + '\n') };
  });
  let previous;
  const manifest = path.join(targetDir, 'profiles.manifest.json');
  assertPath(manifest);
  try { previous = readManifestData(targetDir); }
  catch {
    console.warn('Invalid manifest. Preserving existing profiles and rebuilding ownership from matching content.');
    previous = { names: [], hashes: new Map() };
  }
  const managed = new Map();
  const existing = listProfiles(dir);
  for (const { name, data, hash } of bundled) {
    const file = profilePath(dir, name);
    const current = assertPath(file) && digest(readText(file));
    if (current !== hash) {
      if ((current && current !== previous.hashes.get(name)) ||
          existing.some(other => other !== name && other.toLowerCase() === name.toLowerCase())) {
        console.warn(`Preserved conflicting profile "${name}". Compare it with the bundled version before replacing it.`);
        continue;
      }
      writeJson(file, data);
    }
    managed.set(name, hash);
  }
  for (const name of previous.names) {
    if (!bundled.some(item => item.name === name) && existing.includes(name)) {
      console.warn(`Retired profile "${name}" retained as a custom profile.`);
    }
  }
  writeJson(manifest, { version: 2, profiles: Object.fromEntries(managed) });
  return [...managed.keys()];
}

function run() {
  console.log(`Synced ${syncProfiles(getCCSwitchDir()).length} built-in profiles.`);
}

module.exports = { BUNDLED_PROFILES_DIR, getBundledProfiles, syncProfiles, syncLocked, run };
