'use strict';
const fs = require('fs');
const path = require('path');
const { getCCSwitchDir, getProfilesDir, profilePath } = require('../paths');
const { profileExists, isBuiltIn } = require('../config');
const { withLock } = require('../storage');
const { currentView } = require('./status');

function removeProfile(name, profilesDir, manifestPath) {
  const dir = path.dirname(manifestPath);
  if (!profileExists(name, profilesDir)) throw new Error(`Profile "${name}" not found.`);
  if (!fs.existsSync(manifestPath)) throw new Error('Missing profile manifest. Run `cc-switch sync` first.');
  if (isBuiltIn(name, dir)) throw new Error(`Cannot remove built-in profile "${name}".`);
  fs.unlinkSync(profilePath(profilesDir, name));
}

function run(name) {
  const dir = getCCSwitchDir();
  withLock(dir, () => {
    if (currentView()?.profileName === name) console.warn('Removing the profile does not revoke credentials or change active settings.');
    removeProfile(name, getProfilesDir(), path.join(dir, 'profiles.manifest.json'));
  });
  console.log(`Removed profile "${name}". Existing settings snapshots are unchanged.`);
}

module.exports = { removeProfile, run };
