'use strict';
const TOKEN = 'ANTHROPIC_AUTH_TOKEN';
const URL_KEY = 'ANTHROPIC_BASE_URL';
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
    if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('Unsafe configuration key');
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

function modelSettings(merged) {
  const env = Object.fromEntries(Object.entries(merged.env).filter(([key]) => managedKey(key)));
  return merged.model ? { env, model: merged.model } : { env };
}

module.exports = { deepMerge, buildSettings, modelSettings, managedKey, validatePrivate, validateSettings, object };