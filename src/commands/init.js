'use strict';
const path = require('path');
const readline = require('readline');
const { Writable } = require('stream');
const { getCCSwitchDir } = require('../paths');
const { syncLocked } = require('../sync-profiles');
const { readSettings } = require('../config');
const { assertPath, backup, withLock, writeJson } = require('../storage');
const { validatePrivate } = require('../merge');

const BUNDLED_BASE = path.join(__dirname, '..', 'templates', 'base.json');

function setupConfig(token, baseUrl, targetDir, { replace = false } = {}) {
  const priv = validatePrivate({ ANTHROPIC_AUTH_TOKEN: token, ANTHROPIC_BASE_URL: baseUrl });
  return withLock(targetDir, () => {
    const privatePath = path.join(targetDir, 'private.json');
    const basePath = path.join(targetDir, 'base.json');
    const existing = assertPath(privatePath);
    if (existing && !replace) throw new Error('Already initialized. Run `cc-switch init` again to confirm replacement.');
    if (assertPath(basePath)) readSettings(basePath);
    else writeJson(basePath, readSettings(BUNDLED_BASE));
    const profiles = syncLocked(targetDir);
    if (existing) console.error(`Backup: ${backup(privatePath, targetDir)}`);
    writeJson(privatePath, priv);
    return profiles;
  });
}

async function run() {
  const targetDir = getCCSwitchDir();
  const replace = !!assertPath(path.join(targetDir, 'private.json'));
  // readline 可能一次收到多行粘贴，不能等到下一次提问后再关闭回显。
  const output = new Writable({ write(chunk, encoding, done) { done(); } });
  const rl = readline.createInterface({ input: process.stdin, output, terminal: !!process.stdin.isTTY, historySize: 0 });
  rl.on('SIGINT', () => rl.close());
  const lines = rl[Symbol.asyncIterator]();
  async function prompt(question) {
    process.stderr.write(question);
    const { done, value } = await lines.next();
    process.stderr.write('\n');
    if (done) throw new Error('Initialization cancelled: input closed before completion.');
    return value.trim();
  }
  try {
    if (replace && (await prompt('Replace existing credentials and keep base.json? (y/N): ')).toLowerCase() !== 'y') {
      console.log('Kept existing configuration.');
      process.exitCode = 2;
      return;
    }
    const token = await prompt('ANTHROPIC_AUTH_TOKEN (hidden): ');
    const url = await prompt('ANTHROPIC_BASE_URL (hidden, default: https://api.anthropic.com): ');
    const profiles = setupConfig(token, url || 'https://api.anthropic.com', targetDir, { replace });
    console.log(`Initialized cc-switch in ${targetDir}`);
    console.log(profiles.length ? `Try: cc-switch use ${profiles[0]}` : 'Run `cc-switch list` to see available profiles.');
  } finally { rl.close(); }
}

module.exports = { setupConfig, run };
