'use strict';
const fs = require('fs');
const path = require('path');

const hint = 'Set CC_SWITCH_CLAUDE to the absolute path of a trusted Claude Code executable.';

function executable(file) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function absolute(file, windows) {
  // Windows 的 \foo 和 C:foo 均依赖当前驱动器或目录，不是完整路径。
  return windows ? /^[a-z]:[\\/]/i.test(file) : path.posix.isAbsolute(file);
}

function resolveClaudeBin({ env = process.env, platform = process.platform, cwd = process.cwd() } = {}) {
  const windows = platform === 'win32';
  const override = env.CC_SWITCH_CLAUDE?.trim();
  if (override) {
    if (!absolute(override, windows) || !executable(override)) {
      throw new Error(`Invalid CC_SWITCH_CLAUDE. ${hint}`);
    }
    return override;
  }

  const current = fs.realpathSync.native(cwd);
  const search = env.PATH ?? (windows ? env.Path : undefined) ?? '';
  for (const raw of search.split(windows ? ';' : ':')) {
    const dir = windows ? raw.replace(/^"(.*)"$/, '$1') : raw;
    if (!absolute(dir, windows)) continue;
    for (const name of windows ? ['claude.exe', 'claude.cmd'] : ['claude']) {
      const file = path.join(dir, name);
      if (!executable(file)) continue;
      // 不隐式信任当前目录，包括指向它的目录别名和可执行文件链接。
      if (!path.relative(current, fs.realpathSync.native(dir)) ||
          !path.relative(current, path.dirname(fs.realpathSync.native(file)))) continue;
      return file;
    }
  }
  throw new Error(`claude not found in PATH. ${hint}`);
}

function npmEntry(shim) {
  const unsupported = new Error(`Unsupported or invalid Claude Code npm shim. ${hint}`);
  // 入口只取自预期安装包，拒绝目录联接、符号链接逃逸和路径穿越。
  function checked(file) {
    if (!fs.statSync(file).isFile() || path.relative(file, fs.realpathSync.native(file))) throw unsupported;
    return file;
  }
  try {
    const dir = fs.realpathSync.native(path.dirname(shim));
    const modules = path.basename(dir).toLowerCase() === '.bin' ? '..' : 'node_modules';
    const root = path.join(dir, modules, '@anthropic-ai', 'claude-code');
    const pkg = JSON.parse(fs.readFileSync(checked(path.join(root, 'package.json')), 'utf8'));
    const bin = pkg.bin?.claude;
    if (pkg.name !== '@anthropic-ai/claude-code' || typeof bin !== 'string' ||
        !/^(?:\.\/)?(?:[\w-]+\/)*[\w-]+\.(?:[cm]?js|exe)$/i.test(bin)) throw unsupported;
    const entry = checked(path.join(root, bin));
    const native = /\.exe$/i.test(entry);
    // 仅核对 npm 生成的调用目标，不执行批处理，也不使用其中的解释器或参数。
    const target = path.win32.join(modules, '@anthropic-ai', 'claude-code', bin);
    const text = fs.readFileSync(checked(path.join(dir, 'claude.cmd')), 'utf8');
    const command = text.trim().split(/\r?\n/).at(-1)
      .replace(/%~dp0\\?/gi, '%dp0%\\').replace(/[ \t]+/g, ' ')
      .replace(/^endLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & /i, '');
    const suffix = `"%dp0%\\${target}" %*`;
    const prefixes = native ? [''] : ['"%_prog%" ', 'node ', '@node '];
    if (!prefixes.some(prefix => command === prefix + suffix)) throw unsupported;
    return { entry, native };
  } catch {
    throw unsupported;
  }
}

function buildSpawnInvocation(claudeBin, settingsFile, userArgs, platform = process.platform) {
  const args = ['--settings', settingsFile, ...userArgs];
  if (platform !== 'win32' || /\.exe$/i.test(claudeBin)) return { command: claudeBin, args };
  if (path.win32.basename(claudeBin).toLowerCase() !== 'claude.cmd') {
    throw new Error(`Unsupported Windows launcher. ${hint}`);
  }
  const { entry, native } = npmEntry(claudeBin);
  return native ? { command: entry, args } : { command: process.execPath, args: [entry, ...args] };
}

module.exports = { resolveClaudeBin, buildSpawnInvocation };
