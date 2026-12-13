'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { getCCSwitchDir, getClaudeSettingsPath, getLocalClaudeSettingsPath } = require('../paths');
const { loadProfileBundle, readSettings, writeState } = require('../config');
const { assertPath, backup, withLock, writeJson } = require('../storage');
const { deepMerge, managedKey, buildManaged, cleanManaged, hasPath } = require('../merge');
const { warnInherited } = require('./status');

function checkGitTarget(file) {
  const cwd = path.dirname(path.dirname(file));
  let root = cwd;
  while (!fs.lstatSync(path.join(root, '.git'), { throwIfNoEntry: false })) {
    const parent = path.dirname(root);
    if (parent === root) return;
    root = parent;
  }
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  const binary = (process.env.PATH || '').split(path.delimiter)
    .filter(dir => path.isAbsolute(dir) && path.relative(cwd, dir) !== '')
    .map(dir => path.join(dir, name)).find(f => fs.existsSync(f));
  if (!binary) throw new Error('Cannot verify Git protection: git not found in PATH');
  const target = '.claude/settings.local.json';
  const env = { ...process.env };
  // 检查实际目标目录所属仓库，而非调用方可能指定的另一个工作树或索引。
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[key];
  const git = (...args) => {
    const result = spawnSync(binary, args, { cwd, env, encoding: 'utf8', timeout: 5000 });
    if (args[0] === 'check-ignore' && result.status === 1) return false;
    if (result.error || result.status !== 0) throw new Error(`Cannot verify Git protection for ${target}. Refusing to write credentials.`);
    return result.stdout;
  };
  if (git('ls-files', '-z', '--', target)) throw new Error(`${target} is tracked by Git. Refusing to write credentials.`);
  if (!git('check-ignore', '--', target)) throw new Error(`Git must ignore ${target} before local use. Add it to .git/info/exclude or use \`cc-switch env\`.`);
}

function applyProfile(profileName, settingsPath, configDir, { recordState = true, applyTemplate = false, local = false } = {}) {
  return withLock(configDir, () => {
    const { merged, patch } = loadProfileBundle(configDir, profileName);
    if (local) {
      checkGitTarget(settingsPath);
      warnInherited(patch, 'local');
    }
    const exists = assertPath(settingsPath);
    const current = exists ? readSettings(settingsPath) : {};
    // 仅清除上次写入且用户未修改的受管字段。旧版无摘要，保留不明字段。
    const { env: editedEnv, top: editedTop } = cleanManaged(current, current._ccSwitchManaged);
    const retained = new Set();
    for (const key of Object.keys(current.env || {})) {
      if ((managedKey(key) || editedEnv.includes(key)) && !Object.hasOwn(patch.env, key)) retained.add(key);
    }
    for (const segments of editedTop) {
      if (!hasPath(patch, segments)) retained.add(segments.join('.'));
    }
    if (current.model && !patch.model) retained.add('model');
    if (retained.size) console.warn(`Preserving existing overrides; check these settings: ${[...retained].join(', ')}`);
    const settings = deepMerge(current, applyTemplate ? merged : patch);
    settings._ccSwitchProfile = profileName;
    settings._ccSwitchManaged = buildManaged(patch);
    if (exists) console.error(`Backup: ${backup(settingsPath, configDir)}`);
    writeJson(settingsPath, settings);
    if (recordState) {
      try { writeState({ activeProfile: profileName }, configDir); }
      catch { console.warn('Settings applied, but state.json cache could not be updated.'); }
    }
  });
}

function run(profileName, options = {}) {
  const local = !!options.local;
  const settingsPath = local ? getLocalClaudeSettingsPath(process.cwd()) : getClaudeSettingsPath();
  applyProfile(profileName, settingsPath, getCCSwitchDir(), { recordState: !local, local, applyTemplate: options.applyTemplate });
  console.log(`Switched to profile "${profileName}" (${local ? 'local' : 'global'})`);
  console.log(`Written to: ${settingsPath}`);
}

module.exports = { applyProfile, run };
