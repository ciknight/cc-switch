'use strict';
const fs = require('fs');
const { getCCSwitchDir, getProfilesDir, profilePath } = require('../paths');
const { assertPath, withLock } = require('../storage');
const { openEditor } = require('./edit');

function createProfileStub(name, profilesDir) {
  const filePath = profilePath(profilesDir, name);
  if (!assertPath(profilesDir, true)) throw new Error('Profiles directory not found. Run `cc-switch init` first.');
  if (assertPath(filePath)) throw new Error(`Profile "${name}" already exists. Use \`cc-switch edit ${name}\` to edit it.`);
  fs.writeFileSync(filePath, JSON.stringify({ model: 'sonnet' }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return filePath;
}

function run(name) {
  const filePath = withLock(getCCSwitchDir(), () => createProfileStub(name, getProfilesDir()));
  console.log(`Created profile stub: ${filePath}`);
  openEditor(filePath);
}

module.exports = { createProfileStub, run };
