'use strict';
const { digest } = require('./storage');
const TOKEN = 'ANTHROPIC_AUTH_TOKEN';
const URL_KEY = 'ANTHROPIC_BASE_URL';
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const META_KEYS = new Set(['_ccSwitchProfile', '_ccSwitchManaged']);
const MODEL_KEYS = new Set([
  TOKEN, URL_KEY, 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL',
  'CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'API_TIMEOUT_MS', 'CLAUDE_CODE_EFFORT_LEVEL',
]);

function managedKey(key) {
  return MODEL_KEYS.has(key) || /^ANTHROPIC_DEFAULT_[A-Z0-9_]+_MODEL(?:_NAME|_DESCRIPTION|_SUPPORTED_CAPABILITIES)?$/.test(key);
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateSettings(settings, source) {
  if (!object(settings)) throw new Error(`Failed to parse ${source}: not a JSON object`);
  if (Object.hasOwn(settings, 'model') && (typeof settings.model !== 'string' || !settings.model.trim())) {
    throw new Error(`Invalid model in ${source}`);
  }
  if (Object.hasOwn(settings, 'env')) {
    if (!object(settings.env)) throw new Error(`Invalid env in ${source}: expected an object`);
    for (const [key, value] of Object.entries(settings.env)) {
      if (!key || /[=\0]/.test(key)) {
        throw new Error(`Invalid env key in ${source}`);
      }
      if (typeof value !== 'string') {
        const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
        throw new Error(`Invalid env entry "${key}" in ${source}: expected string, got ${actual}`);
      }
      if (value.includes('\0')) {
        throw new Error(`Invalid env entry "${key}" in ${source}: NUL byte is not allowed`);
      }
    }
  }
  return settings;
}

function validatePrivate(priv) {
  if (!object(priv) || typeof priv[TOKEN] !== 'string' || !priv[TOKEN].trim() || /[\r\n\0]/.test(priv[TOKEN])) {
    throw new Error(`Invalid ${TOKEN}: a nonempty token is required`);
  }
  endpoint(priv[URL_KEY]);
  return priv;
}

function endpoint(value) {
  if (typeof value === 'string' && !/[\s\0]/.test(value)) {
    let url;
    try { url = new URL(value); } catch { /* 不回显地址 */ }
    if (url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash) {
      return url.href.replace(/\/$/, '');
    }
  }
  throw new Error(`Invalid ${URL_KEY}: expected an HTTP(S) URL without user credentials or fragment`);
}

function deepMerge(base, override) {
  const result = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (UNSAFE_KEYS.has(key)) throw new Error('Unsafe configuration key');
    result[key] = object(value) ? deepMerge(object(result[key]) ? result[key] : {}, value) : value;
  }
  return result;
}

function buildSettings(base, profile, priv) {
  validateSettings(base, 'base.json');
  validateSettings(profile, 'profile');
  validatePrivate(priv);
  // 地址变化必须在同一层显式提供配套凭据，不能借用另一端点的密钥。
  const auth = { [URL_KEY]: priv[URL_KEY], [TOKEN]: priv[TOKEN] };
  for (const { env = {} } of [base, profile]) {
    if (Object.hasOwn(env, URL_KEY) && endpoint(env[URL_KEY]) !== endpoint(auth[URL_KEY]) && !Object.hasOwn(env, TOKEN)) {
      throw new Error(`Changing ${URL_KEY} requires an explicit ${TOKEN} in the same configuration`);
    }
    for (const key of [TOKEN, URL_KEY]) if (Object.hasOwn(env, key)) auth[key] = env[key];
    validatePrivate(auth);
  }
  const merged = deepMerge(base, profile);
  return { ...merged, env: { ...merged.env, ...auth } };
}

// 普通切换写入的内容：受管 env 键、model，以及 profile 自身写明的其他字段。
function modelSettings(merged, profile) {
  const declared = profile.env || {};
  const env = Object.fromEntries(Object.entries(merged.env)
    .filter(([key]) => managedKey(key) || Object.hasOwn(declared, key)));
  const extras = {};
  for (const [key, value] of Object.entries(profile)) {
    if (key !== 'env' && key !== 'model' && !META_KEYS.has(key)) extras[key] = value;
  }
  return deepMerge(merged.model ? { env, model: merged.model } : { env }, extras);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (object(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// 字符串沿用旧版的原文摘要；数组按键序无关的 JSON 取摘要。
function leafDigest(value) {
  return digest(typeof value === 'string' ? value : canonicalJson(value));
}

// 对象逐叶子记录摘要，用户改过的叶子不会被当作工具写入而清除。
function snapshot(value) {
  if (!object(value)) return leafDigest(value);
  return Object.fromEntries(Object.keys(value).map(key => [key, snapshot(value[key])]));
}

// 兼容旧版扁平格式：受管 env 键与 model 的摘要放在同一层。
function parseManaged(raw) {
  const env = {};
  const top = {};
  if (!object(raw)) return { env, top };
  if (object(raw.env) || object(raw.top)) {
    for (const [key, value] of Object.entries(object(raw.env) ? raw.env : {})) {
      if (!UNSAFE_KEYS.has(key)) env[key] = value;
    }
    for (const [key, value] of Object.entries(object(raw.top) ? raw.top : {})) {
      if (key !== 'env' && !META_KEYS.has(key) && !UNSAFE_KEYS.has(key)) top[key] = value;
    }
  } else {
    // 旧版只会写入受管 env 键，其余键不能证明出自工具。
    for (const [key, value] of Object.entries(raw)) {
      if (key === 'model') top.model = value;
      else if (managedKey(key)) env[key] = value;
    }
  }
  return { env, top };
}

function buildManaged(patch) {
  const env = {};
  const top = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'env') {
      for (const [name, text] of Object.entries(value)) {
        if (name !== TOKEN && name !== URL_KEY) env[name] = digest(text);
      }
    } else if (!META_KEYS.has(key)) {
      top[key] = snapshot(value);
    }
  }
  return { env, top };
}

function cleanTree(target, tree, retained, prefix = []) {
  if (!object(target) || !object(tree)) return;
  for (const [key, entry] of Object.entries(tree)) {
    if (!Object.hasOwn(target, key)) continue;
    const path = [...prefix, key];
    if (typeof entry === 'string') {
      if (leafDigest(target[key]) === entry) delete target[key];
      else retained.push(path);
    } else if (object(target[key])) {
      cleanTree(target[key], entry, retained, path);
      if (!Object.keys(target[key]).length) delete target[key];
    } else {
      retained.push(path);
    }
  }
}

// 清除上次由工具写入且未被改动的字段，返回被用户改过、仍留在设置里的 env 键和顶层字段路径。
function cleanManaged(current, raw) {
  const edited = { env: [], top: [] };
  const { env, top } = parseManaged(raw);
  for (const [key, hash] of Object.entries(env)) {
    if (!Object.hasOwn(current.env || {}, key)) continue;
    if (typeof current.env[key] === 'string' && digest(current.env[key]) === hash) delete current.env[key];
    else edited.env.push(key);
  }
  cleanTree(current, top, edited.top);
  return edited;
}

function treeMatches(target, tree) {
  if (!object(target) || !object(tree)) return false;
  for (const [key, entry] of Object.entries(tree)) {
    if (!Object.hasOwn(target, key)) return false;
    if (typeof entry === 'string' ? leafDigest(target[key]) !== entry : !treeMatches(target[key], entry)) return false;
  }
  return true;
}

function isManagedModified(settings, raw) {
  const { env, top } = parseManaged(raw);
  for (const [key, hash] of Object.entries(env)) {
    if (typeof settings.env?.[key] !== 'string' || digest(settings.env[key]) !== hash) return true;
  }
  if (!treeMatches(settings, top)) return true;
  const extra = Object.keys(settings.env || {}).filter(managedKey)
    .some(key => key !== TOKEN && key !== URL_KEY && !Object.hasOwn(env, key));
  return extra || (Boolean(settings.model) && !Object.hasOwn(top, 'model'));
}

function hasPath(target, segments) {
  let node = target;
  for (const key of segments) {
    if (!object(node) || !Object.hasOwn(node, key)) return false;
    node = node[key];
  }
  return true;
}

module.exports = {
  deepMerge, buildSettings, modelSettings, managedKey, validatePrivate, validateSettings, object,
  buildManaged, parseManaged, cleanManaged, isManagedModified, hasPath,
};
