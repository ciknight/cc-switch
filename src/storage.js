'use strict';
const fs = require('fs');
const path = require('path');
const { randomUUID, createHash } = require('crypto');

function assertPath(file, directory = false) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && !(directory ? stat.isDirectory() : stat.isFile())) {
    throw new Error(`Refusing link or unexpected file type: ${file}`);
  }
  return stat;
}

function ensureDir(dir) {
  if (!assertPath(dir, true)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertPath(dir, true);
}

function readText(file) {
  assertPath(path.dirname(file), true);
  assertPath(file);
  return fs.readFileSync(file, 'utf8');
}

function readJson(file) {
  const raw = readText(file);
  // JSON.parse 的异常可能包含凭据原文，不能直接透传。
  try { return JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw); }
  catch { throw new Error(`Failed to parse ${file}: invalid JSON`); }
}

function writeJson(file, data) {
  const text = JSON.stringify(data, null, 2) + '\n';
  const dir = path.dirname(file);
  ensureDir(dir);
  assertPath(file);
  const tmp = path.join(dir, `.cc-switch-${randomUUID()}.tmp`);
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, text, 'utf8');
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function backup(file, configDir) {
  const dir = path.join(configDir, 'backups');
  ensureDir(dir);
  if (process.platform !== 'win32') fs.chmodSync(dir, 0o700);
  const dest = path.join(dir, `${path.basename(file)}.${Date.now()}-${randomUUID()}.bak`);
  fs.writeFileSync(dest, readText(file), { flag: 'wx', mode: 0o600 });
  return dest;
}

// 锁覆盖读取、计算和写入；不根据时间猜测其他进程是否仍在工作。
function withLock(dir, action) {
  ensureDir(dir);
  const lock = path.join(dir, '.write-lock');
  try { fs.mkdirSync(lock, { mode: 0o700 }); }
  catch (err) {
    if (err.code !== 'EEXIST') throw err;
    throw new Error(`Configuration busy. Retry later. If no cc-switch process is running, remove the stale lock: ${lock}`);
  }
  try { return action(); } finally { fs.rmdirSync(lock); }
}

function digest(text) {
  return createHash('sha256').update(text).digest('hex');
}

module.exports = { assertPath, ensureDir, readText, readJson, writeJson, backup, withLock, digest };
