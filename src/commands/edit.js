'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { getCCSwitchDir, getProfilesDir, profilePath } = require('../paths');
const { assertPath } = require('../storage');
const { isBuiltIn } = require('../config');

function resolveEditor(env, platform) {
  return env.VISUAL || env.EDITOR || (platform === 'win32' ? 'notepad' : 'nano');
}

// 仅分离参数和成对引号，不经过 shell，保留 Windows 路径中的反斜杠。
function splitEditor(value) {
  if (path.isAbsolute(value) && fs.existsSync(value)) return [value];
  const parts = [];
  let word = '', quote = '';
  for (const char of value.trim()) {
    if (quote) {
      if (quote === char) quote = '';
      else word += char;
    } else if (char === '"' || char === "'") quote = char;
    else if (/\s/.test(char)) {
      if (word) parts.push(word);
      word = '';
    } else word += char;
  }
  if (word) parts.push(word);
  if (quote || !parts.length) throw new Error('Invalid VISUAL or EDITOR command');
  return parts;
}

function openEditor(filePath) {
  const [editor, ...args] = splitEditor(resolveEditor(process.env, process.platform));
  const options = { stdio: 'inherit' };
  // Windows 查找裸程序名时会包含工作目录，不在待编辑项目中解析编辑器。
  if (process.platform === 'win32' && !path.isAbsolute(editor)) options.cwd = path.dirname(process.execPath);
  const result = spawnSync(editor, [...args, filePath], options);
  if (result.error || result.status !== 0) {
    throw new Error(`Editor failed (${result.error?.code || result.signal || result.status}). Edit manually: ${filePath}`);
  }
}

function run(profileName, options) {
  if ([profileName, options.base, options.private].filter(Boolean).length !== 1) {
    throw new Error('Specify exactly one profile name, --base, or --private.');
  }
  const dir = getCCSwitchDir();
  assertPath(dir, true);
  const file = profileName ? profilePath(getProfilesDir(), profileName)
    : path.join(dir, options.base ? 'base.json' : 'private.json');
  assertPath(path.dirname(file), true);
  if (!assertPath(file)) throw new Error(`File not found: ${file}`);
  if (profileName && isBuiltIn(profileName)) console.warn('Editing a built-in profile: sync will preserve changes as a custom profile.');
  openEditor(file);
}

module.exports = { resolveEditor, splitEditor, openEditor, run };
