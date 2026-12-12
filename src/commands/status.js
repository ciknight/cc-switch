'use strict';
const path = require('path');
const { getClaudeSettingsPath, getLocalClaudeSettingsPath, getProfilesDir } = require('../paths');
const { readState, readSettings, listProfiles } = require('../config');
const { assertPath, digest } = require('../storage');
const { managedKey, object } = require('../merge');

function maskToken(token) {
  if (typeof token !== 'string' || token.length < 16) return '***';
  return token.slice(0, 7) + '***' + token.slice(-4);
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return '***';
    return url.origin + (url.pathname === '/' ? '' : '/…');
  } catch { return '***'; }
}

function redactSettings(settings) {
  const env = {};
  for (const [key, value] of Object.entries(settings.env)) {
    if (key === 'ANTHROPIC_BASE_URL') env[key] = safeUrl(value);
    else if (managedKey(key) && key !== 'ANTHROPIC_AUTH_TOKEN') env[key] = value;
    else env[key] = '***';
  }
  return { ...settings, env };
}

function settingsLayers(cwd = process.cwd()) {
  return {
    global: getClaudeSettingsPath(),
    project: path.join(cwd, '.claude', 'settings.json'),
    local: getLocalClaudeSettingsPath(cwd),
  };
}

function readLayers(layers) {
  const entries = [];
  for (const [scope, file] of Object.entries(layers)) {
    if (!file || !assertPath(file)) continue;
    entries.push({ scope, sourcePath: file, settings: readSettings(file) });
  }
  return entries;
}

function resolveEffectiveView(localPath, globalPath, state = {}, projectPath) {
  const layers = readLayers({ global: globalPath, project: projectPath, local: localPath });
  if (!layers.length) return null;
  const env = {};
  let model, profileName, source;
  for (const layer of layers) {
    const { settings, scope } = layer;
    const keys = Object.keys(settings.env || {}).filter(managedKey);
    if (!settings.model && !keys.length && !settings._ccSwitchProfile) continue;
    const inherited = (model && !settings.model) || Object.keys(env).some(k => !keys.includes(k));
    if (settings.model) model = settings.model;
    for (const key of keys) env[key] = settings.env[key];
    profileName = settings._ccSwitchProfile;
    if (!profileName && scope === 'global') {
      profileName = (typeof state === 'function' ? state() : state).activeProfile;
    }
    if (typeof profileName !== 'string') profileName = undefined;
    if (object(settings._ccSwitchManaged)) {
      const changed = Object.entries(settings._ccSwitchManaged).some(([key, hash]) => {
        const value = key === 'model' ? settings.model : settings.env?.[key];
        return typeof value !== 'string' || digest(value) !== hash;
      });
      const extra = keys.some(key => key !== 'ANTHROPIC_AUTH_TOKEN' && key !== 'ANTHROPIC_BASE_URL' &&
        !Object.hasOwn(settings._ccSwitchManaged, key));
      if (changed || extra || (settings.model && !Object.hasOwn(settings._ccSwitchManaged, 'model'))) {
        profileName = '(modified)';
      }
    }
    if (inherited) profileName = '(mixed)';
    source = layer;
  }
  const { scope, sourcePath } = source || layers.at(-1);
  return {
    scope, sourcePath, profileName: profileName || '(unknown)', model,
    anthropicModel: env.ANTHROPIC_MODEL, baseUrl: env.ANTHROPIC_BASE_URL,
    authToken: env.ANTHROPIC_AUTH_TOKEN,
  };
}

function currentView() {
  const { global, project, local } = settingsLayers();
  return resolveEffectiveView(local, global, readState, project);
}

function warnInherited(settings, scope) {
  const paths = settingsLayers();
  if (scope === 'local') delete paths.local;
  const inherited = new Set();
  for (const { settings: lower } of readLayers(paths)) {
    if (lower.model && !settings.model) inherited.add('model');
    for (const key of Object.keys(lower.env || {})) {
      if (managedKey(key) && !Object.hasOwn(settings.env, key)) inherited.add(key);
    }
  }
  if (inherited.size) console.warn(`Warning: ${scope} may inherit settings from lower layers: ${[...inherited].join(', ')}`);
}

function formatStatus(view) {
  const lines = [
    `Source         : ${view.sourcePath} (${view.scope})`,
    `Active profile : ${view.profileName}`,
    `Model (top)    : ${view.model || 'not set'}`,
  ];
  if (view.anthropicModel) lines.push(`ANTHROPIC_MODEL: ${view.anthropicModel}`);
  lines.push(`BASE_URL       : ${view.baseUrl ? safeUrl(view.baseUrl) : 'not set'}`);
  lines.push(`AUTH_TOKEN     : ${view.authToken ? maskToken(view.authToken) : 'not set'}`);
  return lines;
}

function run() {
  const view = currentView();
  if (!view) {
    console.log('No active settings found. Run `cc-switch use <profile>` or `cc-switch local <profile>` to activate one.');
    return;
  }
  if (!view.profileName.startsWith('(') && !listProfiles(getProfilesDir()).includes(view.profileName)) {
    view.profileName += ' (removed)';
  }
  formatStatus(view).forEach(line => console.log(line));
}

module.exports = { formatStatus, maskToken, resolveEffectiveView, run, currentView, warnInherited, redactSettings };
