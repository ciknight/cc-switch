'use strict';
const os = require('os');
const path = require('path');

function getCCSwitchDir() {
  return path.join(os.homedir(), '.cc-switch');
}

function getProfilesDir() {
  return path.join(getCCSwitchDir(), 'profiles');
}

function getClaudeSettingsPath() {
  return path.join(os.homedir(), '.claude', 'settings.json');
}

function getLocalClaudeSettingsPath(cwd) {
  return path.join(cwd, '.claude', 'settings.local.json');
}

function validateProfileName(name) {
  if (typeof name !== 'string' || !/^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,119}$/u.test(name) ||
      name.endsWith('.') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new Error('Invalid profile name. Use letters, digits, underscores, dots or hyphens, not a path.');
  }
  return name;
}

function profilePath(dir, name) {
  return path.join(dir, `${validateProfileName(name)}.json`);
}

module.exports = { getCCSwitchDir, getProfilesDir, getClaudeSettingsPath, getLocalClaudeSettingsPath, validateProfileName, profilePath };
