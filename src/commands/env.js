'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { loadSettings } = require('../config');
const { modelSettings } = require('../merge');
const { getCCSwitchDir } = require('../paths');
const { resolveClaudeBin, buildSpawnInvocation } = require('../launcher');
const { warnInherited, redactSettings } = require('./status');

function buildEnvSettings(configDir, profileName) {
  return modelSettings(loadSettings(configDir, profileName));
}

function waitForChild(child) {
  return new Promise((resolve, reject) => {
    let interrupted = false;
    let terminationTimer;
    function detach() {
      clearTimeout(terminationTimer);
      process.off('SIGINT', onInterrupt);
      process.off('SIGTERM', onTerminate);
      child.off('error', onError);
      child.off('close', onClose);
    }
    function onError(err) {
      detach();
      reject(err);
    }
    function onClose(code) {
      detach();
      resolve(code ?? 1);
    }
    function forceExit(code) {
      try {
        child.kill('SIGKILL');
        onClose(code);
      } catch (err) {
        onError(err);
      }
    }
    function onInterrupt() {
      // 共享控制台已将 Ctrl+C 送到子进程；Windows 上再次 kill 会直接结束交互会话。
      if (interrupted) return forceExit(130);
      interrupted = true;
    }
    function onTerminate() {
      if (terminationTimer) return forceExit(143);
      terminationTimer = setTimeout(() => forceExit(143), 5000);
      try {
        child.kill('SIGTERM');
      } catch (err) {
        onError(err);
      }
    }
    child.once('error', onError);
    child.once('close', onClose);
    process.on('SIGINT', onInterrupt);
    process.on('SIGTERM', onTerminate);
  });
}

async function launch(profileName, userArgs, opts = {}) {
  const settings = buildEnvSettings(opts.configDir || getCCSwitchDir(), profileName);
  if (opts.warn) warnInherited(settings, 'env');
  // 校验启动入口后再创建含凭据的文件，查找失败时不落盘。
  const bin = opts.claudeBin ? resolveClaudeBin({ env: { CC_SWITCH_CLAUDE: opts.claudeBin } })
    : (opts.resolveBin || resolveClaudeBin)();
  const settingsFile = path.join(os.tmpdir(), `cc-switch-env-${process.pid}-${crypto.randomUUID()}.json`);
  const { command, args } = buildSpawnInvocation(bin, settingsFile, userArgs);
  const fd = fs.openSync(settingsFile, 'wx', 0o600);
  let cleaned = false;
  function cleanup() {
    if (cleaned) return;
    try {
      fs.unlinkSync(settingsFile);
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.error(`Warning: could not remove temporary settings; delete "${settingsFile}" manually.`);
        return;
      }
    }
    cleaned = true;
  }

  let code;
  try {
    process.once('exit', cleanup);
    try {
      fs.writeFileSync(fd, JSON.stringify(settings, null, 2) + '\n');
    } finally {
      fs.closeSync(fd);
    }
    const modelSuffix = settings.model ? `, model: ${settings.model}` : '';
    console.error(`[cc-switch] session profile "${profileName}"${modelSuffix}`);
    try {
      const child = (opts.spawnFn || spawn)(command, args, { stdio: 'inherit', shell: false });
      code = await waitForChild(child);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        throw new Error(`claude not found at "${command}". Check PATH or set CC_SWITCH_CLAUDE.`);
      }
      throw err;
    }
  } finally {
    process.off('exit', cleanup);
    cleanup();
  }
  return cleaned ? code : code || 1;
}

async function run(profileName, userArgs, options = {}) {
  try {
    if (options.print) {
      const settings = buildEnvSettings(options.configDir || getCCSwitchDir(), profileName);
      console.log(JSON.stringify(redactSettings(settings), null, 2));
      return;
    }
    // Commander 保留的首个分隔符不传给 Claude，其余参数均原样透传。
    const args = userArgs[0] === '--' ? userArgs.slice(1) : userArgs;
    const code = await launch(profileName, args, { ...options, warn: !options.configDir });
    process.exit(code);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { buildEnvSettings, resolveClaudeBin, buildSpawnInvocation, launch, run };
