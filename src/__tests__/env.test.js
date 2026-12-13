'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

let tmpDir;
let ccDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc switch env '));
  jest.spyOn(os, 'tmpdir').mockReturnValue(tmpDir);
  ccDir = path.join(tmpDir, 'cc');
  fs.mkdirSync(path.join(ccDir, 'profiles'), { recursive: true });
  fs.writeFileSync(path.join(ccDir, 'private.json'), JSON.stringify({
    ANTHROPIC_AUTH_TOKEN: 'sk-test',
    ANTHROPIC_BASE_URL: 'https://api.test',
  }), 'utf8');
  fs.writeFileSync(path.join(ccDir, 'base.json'), JSON.stringify({
    env: { CLAUDE_CODE_ATTRIBUTION_HEADER: '0' },
    permissions: { allow: [] },
    language: 'Chinese',
  }), 'utf8');
  fs.writeFileSync(path.join(ccDir, 'profiles', 'sonnet.json'), JSON.stringify({ model: 'sonnet' }), 'utf8');
  fs.writeFileSync(path.join(ccDir, 'profiles', 'glm.json'), JSON.stringify({
    model: 'sonnet',
    env: { ANTHROPIC_MODEL: 'glm-5.1' },
  }), 'utf8');
  fs.writeFileSync(path.join(ccDir, 'profiles', 'bare.json'), JSON.stringify({
    env: { ANTHROPIC_MODEL: 'bare-model' },
  }), 'utf8');
  fs.writeFileSync(path.join(ccDir, 'profiles', 'high.json'), JSON.stringify({
    effortLevel: 'high',
    env: { ANTHROPIC_MODEL: 'high-model', EXTRA: '1' },
  }), 'utf8');
});
afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(tmpDir, { recursive: true });
});

test('buildEnvSettings includes the settings written in the profile itself', () => {
  const { buildEnvSettings } = require('../commands/env');
  const out = buildEnvSettings(ccDir, 'high');
  expect(out.effortLevel).toBe('high');
  expect(out.env.EXTRA).toBe('1');
  expect(out.env.CLAUDE_CODE_ATTRIBUTION_HEADER).toBeUndefined(); // base.json 的非受管 env 不注入
  expect(out.language).toBeUndefined(); // base.json 的非模型字段不注入
  expect(out.permissions).toBeUndefined();
});

test('buildEnvSettings returns merged env plus model only', () => {
  const { buildEnvSettings } = require('../commands/env');
  const out = buildEnvSettings(ccDir, 'glm');
  expect(out.env.ANTHROPIC_MODEL).toBe('glm-5.1');
  expect(out.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-test');
  expect(out.env.ANTHROPIC_BASE_URL).toBe('https://api.test');
  expect(out.env.CLAUDE_CODE_ATTRIBUTION_HEADER).toBeUndefined(); // 非受管的 base.json 项不注入
  expect(out.model).toBe('sonnet');
  expect(Object.keys(out).sort()).toEqual(['env', 'model']); // 不含 permissions/language 等
});

test('buildEnvSettings omits model key when profile has none', () => {
  const { buildEnvSettings } = require('../commands/env');
  const out = buildEnvSettings(ccDir, 'bare');
  expect(out.env.ANTHROPIC_MODEL).toBe('bare-model');
  expect('model' in out).toBe(false);
  expect(Object.keys(out)).toEqual(['env']);
});

test('buildEnvSettings throws for missing profile', () => {
  const { buildEnvSettings } = require('../commands/env');
  expect(() => buildEnvSettings(ccDir, 'nope')).toThrow('not found');
});

test('buildEnvSettings throws init hint when base.json missing', () => {
  const { buildEnvSettings } = require('../commands/env');
  fs.rmSync(path.join(ccDir, 'base.json'));
  expect(() => buildEnvSettings(ccDir, 'glm')).toThrow('cc-switch init');
});

test('buildEnvSettings throws init hint when private.json missing', () => {
  const { buildEnvSettings } = require('../commands/env');
  fs.rmSync(path.join(ccDir, 'private.json'));
  expect(() => buildEnvSettings(ccDir, 'glm')).toThrow('cc-switch init');
});

describe('launch', () => {
  function makeFakeSpawn() {
    const calls = [];
    const children = [];
    const spawnFn = (command, args, opts) => {
      calls.push({ command, args, opts });
      const child = new EventEmitter();
      child.kill = jest.fn();
      children.push(child);
      return child;
    };
    return { spawnFn, calls, children };
  }

  function ccSwitchEnvFiles() {
    return fs.readdirSync(os.tmpdir()).filter(f => f.startsWith('cc-switch-env-'));
  }

  function settingsFileFrom(spawnCall) {
    const idx = spawnCall.args.indexOf('--settings');
    expect(idx).toBeGreaterThanOrEqual(0);
    return spawnCall.args[idx + 1];
  }

  test('spawns claude with --settings temp file and cleans up', async () => {
    const { launch } = require('../commands/env');
    const fake = makeFakeSpawn();
    const p = launch('glm', ['-c'], { configDir: ccDir, claudeBin: process.execPath, spawnFn: fake.spawnFn });
    const settingsFile = settingsFileFrom(fake.calls[0]);
    expect(settingsFile).toMatch(/cc-switch-env-/);
    expect(fs.existsSync(settingsFile)).toBe(true);
    expect(fake.calls[0].opts.stdio).toBe('inherit');
    fake.children[0].emit('close', 0);
    await expect(p).resolves.toBe(0);
    expect(fs.existsSync(settingsFile)).toBe(false);
  });

  test('writes only env+model into temp file', async () => {
    const { launch } = require('../commands/env');
    const fake = makeFakeSpawn();
    const p = launch('glm', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: fake.spawnFn });
    const settingsFile = settingsFileFrom(fake.calls[0]);
    const content = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    expect(Object.keys(content).sort()).toEqual(['env', 'model']);
    expect(content.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-test');
    fake.children[0].emit('close', 0);
    await p;
  });

  test('writes profile-level settings into the temp file', async () => {
    const { launch } = require('../commands/env');
    const fake = makeFakeSpawn();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const p = launch('high', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: fake.spawnFn });
    const content = JSON.parse(fs.readFileSync(settingsFileFrom(fake.calls[0]), 'utf8'));
    expect(content.effortLevel).toBe('high');
    expect(content.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-test');
    fake.children[0].emit('close', 0);
    await p;
  });

  test('passes nonzero exit code through', async () => {
    const { launch } = require('../commands/env');
    const fake = makeFakeSpawn();
    const p = launch('glm', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: fake.spawnFn });
    const settingsFile = settingsFileFrom(fake.calls[0]);
    fake.children[0].emit('close', 2);
    await expect(p).resolves.toBe(2);
    expect(fs.existsSync(settingsFile)).toBe(false);
  });

  test('rejects and cleans up on spawn error', async () => {
    const { launch } = require('../commands/env');
    const fake = makeFakeSpawn();
    const p = launch('glm', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: fake.spawnFn });
    const settingsFile = settingsFileFrom(fake.calls[0]);
    fake.children[0].emit('error', Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
    await expect(p).rejects.toThrow('CC_SWITCH_CLAUDE');
    expect(fs.existsSync(settingsFile)).toBe(false);
  });

  test('throws listing profiles for missing profile', async () => {
    const { launch } = require('../commands/env');
    const before = ccSwitchEnvFiles();
    await expect(launch('nope', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: () => {} })).rejects.toThrow('glm');
    expect(ccSwitchEnvFiles()).toEqual(before); // no temp file written for missing profile
  });

  test('cleans up and prints no session line when claude resolution fails', async () => {
    const { launch } = require('../commands/env');
    const before = ccSwitchEnvFiles();
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(launch('glm', [], {
        configDir: ccDir,
        resolveBin: () => { throw new Error('claude not found in PATH'); },
        spawnFn: () => { throw new Error('spawn should not run'); },
      })).rejects.toThrow('claude not found');
      const printed = errSpy.mock.calls.map(c => c.join(' ')).join('\n');
      expect(printed).not.toContain('session profile');
    } finally {
      errSpy.mockRestore();
    }
    expect(ccSwitchEnvFiles()).toEqual(before); // no token file leaked
  });

  test('throws init hint when base.json missing', async () => {
    const { launch } = require('../commands/env');
    fs.rmSync(path.join(ccDir, 'base.json'));
    await expect(launch('glm', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: () => {} })).rejects.toThrow('cc-switch init');
  });

  test('shows init hint on completely uninitialized config dir', async () => {
    const { launch, run } = require('../commands/env');
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-switch-env-empty-'));
    try {
      await expect(launch('glm', [], { configDir: emptyDir, claudeBin: process.execPath, spawnFn: () => {} })).rejects.toThrow('cc-switch init');
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
      try {
        await run('glm', [], { print: true, configDir: emptyDir });
        expect(errSpy.mock.calls[0][0]).toContain('cc-switch init');
      } finally {
        errSpy.mockRestore();
        exitSpy.mockRestore();
      }
    } finally {
      fs.rmSync(emptyDir, { recursive: true });
    }
  });

  test('prints session line without token', async () => {
    const { launch } = require('../commands/env');
    const fake = makeFakeSpawn();
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const p = launch('glm', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: fake.spawnFn });
      fake.children[0].emit('close', 0);
      await p;
      const printed = errSpy.mock.calls.map(c => c.join(' ')).join('\n');
      expect(printed).toContain('glm');
      expect(printed).not.toContain('sk-test');
    } finally {
      errSpy.mockRestore();
    }
  });

  test('run --print outputs settings JSON without launching', async () => {
    const { run } = require('../commands/env');
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const spawnFn = jest.fn();
    try {
      await run('glm', [], { print: true, configDir: ccDir, spawnFn });
      const printed = logSpy.mock.calls.map(c => c.join(' ')).join('\n');
      expect(printed).toContain('ANTHROPIC_MODEL');
      expect(printed).toContain('"model"');
      expect(printed).not.toContain('sk-test');
      expect(ccSwitchEnvFiles()).toEqual([]);
      expect(spawnFn).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });

  test('run --print reports error for missing profile without throwing', async () => {
    const { run } = require('../commands/env');
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
    try {
      await run('nope', [], { print: true, configDir: ccDir });
      expect(errSpy.mock.calls[0][0]).toContain('not found');
      expect(errSpy.mock.calls[0][0]).toContain('glm'); // spec: list available profiles
      expect(exitSpy).toHaveBeenCalledWith(1);
    } finally {
      errSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });

  test('cleans up temp file on process exit hook', async () => {
    const { launch } = require('../commands/env');
    const fake = makeFakeSpawn();
    const p = launch('glm', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: fake.spawnFn });
    const settingsFile = settingsFileFrom(fake.calls[0]);
    expect(fs.existsSync(settingsFile)).toBe(true);
    process.emit('exit');
    expect(fs.existsSync(settingsFile)).toBe(false);
    fake.children[0].emit('close', 0);
    await p; // exit-hook cleanup is idempotent; launch still resolves
  });

  test('run strips leading -- from passthrough args', async () => {
    const { run } = require('../commands/env');
    const fake = makeFakeSpawn();
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
    try {
      const p = run('glm', ['--', '--version', '--', '--print'], { configDir: ccDir, claudeBin: process.execPath, spawnFn: fake.spawnFn });
      fake.children[0].emit('close', 18);
      await p;
      expect(fake.calls[0].args.slice(2)).toEqual(['--version', '--', '--print']);
      expect(exitSpy).toHaveBeenCalledWith(18);
    } finally {
      exitSpy.mockRestore();
    }
  });

  function listeners() {
    return ['SIGINT', 'SIGTERM', 'exit'].map(name => process.listeners(name));
  }

  test('synchronous spawn errors leave no listeners or temporary credentials', async () => {
    const before = listeners();
    const spawnFn = () => { throw new Error('spawn failed'); };
    await expect(require('../commands/env').launch('glm', [], {
      configDir: ccDir, claudeBin: process.execPath, spawnFn,
    })).rejects.toThrow('spawn failed');
    expect(listeners()).toEqual(before);
    expect(ccSwitchEnvFiles()).toEqual([]);
  });

  test('an existing file at the generated name is neither overwritten nor deleted', async () => {
    const { launch } = require('../commands/env');
    jest.spyOn(require('crypto'), 'randomUUID').mockReturnValue('collision');
    const file = path.join(tmpDir, `cc-switch-env-${process.pid}-collision.json`);
    fs.writeFileSync(file, 'sentinel');
    const spawnFn = jest.fn();
    await expect(launch('glm', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn })).rejects.toMatchObject({ code: 'EEXIST' });
    expect(spawnFn).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, 'utf8')).toBe('sentinel');
  });

  test('a failed write closes and removes the partially written settings', async () => {
    const { launch } = require('../commands/env');
    const before = listeners();
    jest.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => { throw new Error('disk full'); });
    await expect(launch('glm', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: jest.fn() })).rejects.toThrow('disk full');
    expect(listeners()).toEqual(before);
    expect(ccSwitchEnvFiles()).toEqual([]);
  });

  test('warns without leaking credentials if unlink fails and preserves child failure', async () => {
    const { launch } = require('../commands/env');
    const fake = makeFakeSpawn();
    const err = jest.spyOn(console, 'error').mockImplementation(() => {});
    const p = launch('glm', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: fake.spawnFn });
    jest.spyOn(fs, 'unlinkSync').mockImplementationOnce(() => { throw new Error('sk-test'); });
    fake.children[0].emit('close', 17);
    await expect(p).resolves.toBe(17);
    const output = err.mock.calls.flat().join(' ');
    expect(output).toContain(settingsFileFrom(fake.calls[0]));
    expect(output).not.toContain('sk-test');
  });

  test('forwards SIGTERM, waits for the child and detaches signal handlers', async () => {
    const { launch } = require('../commands/env');
    const fake = makeFakeSpawn();
    const before = listeners();
    const p = launch('glm', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: fake.spawnFn });
    process.emit('SIGTERM');
    expect(fake.children[0].kill).toHaveBeenCalledWith('SIGTERM');
    expect(ccSwitchEnvFiles()).toHaveLength(1);
    fake.children[0].emit('close', 143);
    await expect(p).resolves.toBe(143);
    expect(listeners()).toEqual(before);
    expect(ccSwitchEnvFiles()).toEqual([]);
  });

  test('SIGTERM escalates after a bounded wait if the child ignores it', async () => {
    const { launch } = require('../commands/env');
    const fake = makeFakeSpawn();
    const before = listeners();
    jest.useFakeTimers();
    try {
      const p = launch('glm', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: fake.spawnFn });
      process.emit('SIGTERM');
      jest.advanceTimersByTime(5000);
      await expect(p).resolves.toBe(143);
      expect(fake.children[0].kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
      expect(listeners()).toEqual(before);
      expect(ccSwitchEnvFiles()).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  test('signal forwarding errors still release listeners and credentials', async () => {
    const { launch } = require('../commands/env');
    const fake = makeFakeSpawn();
    const before = listeners();
    const p = launch('glm', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: fake.spawnFn });
    fake.children[0].kill.mockImplementation(() => { throw new Error('kill failed'); });
    process.emit('SIGTERM');
    await expect(p).rejects.toThrow('kill failed');
    expect(listeners()).toEqual(before);
    expect(ccSwitchEnvFiles()).toEqual([]);
  });

  test('second SIGINT exits with 130 and cleans up', async () => {
    const fake = makeFakeSpawn();
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
    try {
      const p = require('../commands/env').run('glm', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: fake.spawnFn });
      const settingsFile = settingsFileFrom(fake.calls[0]);
      process.emit('SIGINT');
      expect(fake.children[0].kill).not.toHaveBeenCalled();
      expect(fs.existsSync(settingsFile)).toBe(true);
      expect(exitSpy).not.toHaveBeenCalled();
      process.emit('SIGINT');
      await p;
      expect(fake.children[0].kill).toHaveBeenCalledWith('SIGKILL');
      expect(exitSpy).toHaveBeenCalledWith(130);
      expect(fs.existsSync(settingsFile)).toBe(false);
    } finally {
      exitSpy.mockRestore();
    }
  });

  test('signal-killed child (code null) resolves exit code 1', async () => {
    const { launch } = require('../commands/env');
    const fake = makeFakeSpawn();
    const p = launch('glm', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: fake.spawnFn });
    fake.children[0].emit('close', null, 'SIGTERM');
    await expect(p).resolves.toBe(1);
  });

  test('creates temp file with 0600 mode on unix', async () => {
    const { launch } = require('../commands/env');
    const fake = makeFakeSpawn();
    const p = launch('glm', [], { configDir: ccDir, claudeBin: process.execPath, spawnFn: fake.spawnFn });
    const settingsFile = settingsFileFrom(fake.calls[0]);
    if (process.platform !== 'win32') {
      expect(fs.statSync(settingsFile).mode & 0o777).toBe(0o600);
    }
    fake.children[0].emit('close', 0);
    await p;
  });
});
