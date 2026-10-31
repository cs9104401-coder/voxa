'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');

// The text sanitisers below strip control characters on purpose, so the
// regexes name them.
/* eslint-disable no-control-regex */
const {
  PROVIDERS, LIMITS, STT_CLOUD_PROVIDERS, VOICE_COMMAND_MODE_IDS, WHISPER_PRESETS, ASR_ENGINES,
  ASR_COMPUTE_TYPES, ASR_DEVICES, normalizeOmniInstruct,
  ISLAND_DWELL_OPTIONS, NOTCH_OPTIONS, NOTCH_SCALE_RANGE, NOTCH_OFFSET_RANGE
} = require('./constants.cjs');
const {
  isValidPermissionMode,
  normalizePermissionMode,
  normalizeCustomPermissions,
  legacyPermissionSettings
} = require('./permissions.cjs');

function userFile(name) {
  return path.join(app.getPath('userData'), name);
}

const SETTINGS_FILE = 'settings.json';
let profileGuard = { tooNew: false, foundVersion: 0, supportedVersion: 0 };

class SettingsProfileNewerError extends Error {
  constructor(foundVersion, supportedVersion) {
    super(`Voxa settings are read-only. This profile was created by settings v${foundVersion}, but this build supports v${supportedVersion}. Update Voxa to change settings. Your file was not modified.`);
    this.name = 'SettingsProfileNewerError';
    this.code = 'SETTINGS_PROFILE_NEWER';
    this.foundVersion = foundVersion;
    this.supportedVersion = supportedVersion;
  }
}

function settingsProfileMessage(guard = profileGuard) {
  return `Voxa settings are read-only. This profile was created by settings v${guard.foundVersion}, but this build supports v${guard.supportedVersion}. Update Voxa to change settings. Your file was not modified.`;
}

function settingsVersionOf(value) {
  const version = Number(value?.settingsVersion);
  return Number.isInteger(version) && version > 0 ? version : 1;
}

function readSettingsVersion(file) {
  try {
    return settingsVersionOf(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT') return 1;
    // Fail closed: an unreadable file must never be replaced blindly.
    throw new Error(`Could not verify the settings version before saving: ${error.message}`);
  }
}

function getProfileGuard() {
  return { ...profileGuard };
}

function readJson(name, fallback, log) {
  const file = userFile(name);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    const backup = `${file}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(file, backup);
      log?.warn('settings load', `Could not parse ${name}; moved it to ${path.basename(backup)} and used defaults. ${error.message}`);
    } catch (renameError) {
      log?.error('settings load', `Could not parse ${name}; using defaults. ${error.message}. Backup failed: ${renameError.message}`);
    }
    return fallback;
  }
}

function writeJson(name, value) {
  const file = userFile(name);
  if (name === SETTINGS_FILE) {
    const diskVersion = readSettingsVersion(file);
    const nextVersion = settingsVersionOf(value);
    if (diskVersion > nextVersion) throw new SettingsProfileNewerError(diskVersion, nextVersion);
  }
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fs.renameSync(temporary, file);
  } catch (error) {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      // The original write error is more useful than cleanup failure.
    }
    throw new Error(`Could not save ${name}: ${error.message}`);
  }
}

function readSecrets(log) {
  try {
    if (!safeStorage.isEncryptionAvailable()) return {};
    const file = userFile('provider-keys.enc');
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([name, value]) => (
      Object.hasOwn(PROVIDERS, name)
      && name !== 'local'
      && typeof value === 'string'
      && value.length > 0
      && value.length <= 10000
      && !/[\r\n]/.test(value)
    )));
  } catch (error) {
    if (error.code !== 'ENOENT') log?.error('provider keys', `Could not read encrypted provider keys: ${error.message}`);
    return {};
  }
}

function writeSecrets(value) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('OS secure storage is unavailable. API keys were not saved.');
  const file = userFile('provider-keys.enc');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(temporary, safeStorage.encryptString(JSON.stringify(value)));
    fs.renameSync(temporary, file);
  } catch (error) {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      // Keep the original error.
    }
    throw new Error(`Could not save provider keys: ${error.message}`);
  }
}

const LOCAL_HTTP_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const BASE_URL_ERROR = 'Base URL must be https, or http only for localhost / 127.0.0.1.';

function normalizeUrl(value) {
  const text = String(value || '').trim();
  if (!text || text.length > 500) return null;
  try {
    const parsed = new URL(text);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    if (parsed.username || parsed.password) return null;
    return parsed.href.replace(/\/$/, '');
  } catch {
    return null;
  }
}

function normalizeProviderUrl(providerName, value) {
  const text = String(value || '').trim().replace(/\/+$/, '');
  if (!text || text.length > 500) return null;
  try {
    const parsed = new URL(text);
    if (parsed.username || parsed.password) return null;
    const localHttp = parsed.protocol === 'http:' && LOCAL_HTTP_HOSTNAMES.has(parsed.hostname);
    if (parsed.protocol !== 'https:' && !localHttp) return null;
    return parsed.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function normalizeProviders(raw, base) {
  const result = structuredClone(base);
  if (!raw || typeof raw !== 'object') return result;
  for (const name of Object.keys(base)) {
    const candidate = raw[name];
    if (!candidate || typeof candidate !== 'object') continue;
    const url = normalizeProviderUrl(name, candidate.url);
    const model = typeof candidate.model === 'string' ? candidate.model.trim().slice(0, 200) : '';
    if (url) result[name].url = url;
    if (model) result[name].model = model;
  }
  return result;
}

function loadSettings(base, userName, log, isValidHotkey) {
  const raw = readJson(SETTINGS_FILE, {}, log);
  const settings = { ...structuredClone(base), displayName: userName, autoCheckUpdates: true };
  const supportedVersion = settingsVersionOf(base);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    profileGuard = { tooNew: false, foundVersion: 0, supportedVersion };
    return settings;
  }

  const rawVersion = settingsVersionOf(raw);
  const newerProfile = rawVersion > supportedVersion;
  profileGuard = { tooNew: newerProfile, foundVersion: rawVersion, supportedVersion };
  if (newerProfile) {
    const file = userFile(SETTINGS_FILE);
    const backup = `${file}.newer-v${rawVersion}.bak`;
    try {
      fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
      log?.warn('settings load', `Profile is settings v${rawVersion}, newer than this build's v${supportedVersion}. Settings are read-only; backup saved to ${path.basename(backup)}.`);
    } catch (error) {
      if (error.code === 'EEXIST') {
        log?.warn('settings load', `Profile is settings v${rawVersion}, newer than this build's v${supportedVersion}. Settings are read-only; keeping existing backup ${path.basename(backup)}.`);
      } else {
        log?.warn('settings load', `Profile is settings v${rawVersion}, newer than this build's v${supportedVersion}. Settings are read-only; backup failed: ${error.message}`);
      }
    }
  }

  const stringFields = {
    whisperModel: 120,
    sttModel: 120,
    sttCloudProvider: 40,
    fallbackProvider: 40,
    lastCloudProvider: 40,
    microphoneId: 300,
    communityUrl: LIMITS.MAX_COMMUNITY_URL_CHARS,
    displayName: LIMITS.MAX_PROFILE_NAME_CHARS,
    ttsEngine: 20,
    ttsVoice: 60,
    ttsTier: 20,
    ttsModelVariant: 10,
    ttsOmniMode: 20,
    ttsOmniInstruct: 400,
    ttsOmniRefAudio: 1024,
    ttsOmniRefText: 400,
    ttsOmniLanguage: 40,
    ttsFallbackEngine: 20,
    asrEngine: 80,
    asrComputeType: 20,
    asrLanguage: 40,
    mediaInclude: 300,
    mediaIgnore: 300
  };
  for (const [key, max] of Object.entries(stringFields)) {
    if (typeof raw[key] === 'string') {
      settings[key] = raw[key].replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
    }
  }
  if (!settings.whisperModel) settings.whisperModel = base.whisperModel;
  const booleanFields = ['dictationEnabled', 'agentEnabled', 'agentFullAccess', 'fallbackEnabled', 'startWithWindows', 'paused', 'historyEnabled', 'spokenReplies', 'companionEnabled', 'companionFollow', 'autoCheckUpdates',
    'ttsGpu', 'ttsAutoVoice', 'ttsBatterySaver', 'asrWordTimestamps', 'asrVad',
    'notchFx', 'companionAffection', 'mediaEqualizer', 'mediaArt', 'mediaTint'];
  for (const key of booleanFields) {
    if (typeof raw[key] === 'boolean') settings[key] = raw[key];
  }
  if (['agent', 'dictation'].includes(raw.mode)) settings.mode = raw.mode;
  if (typeof raw.voiceCommandMode === 'string') {
    if (VOICE_COMMAND_MODE_IDS.has(raw.voiceCommandMode)) settings.voiceCommandMode = raw.voiceCommandMode;
    else log?.warn('settings load', `Unsupported voice command mode "${raw.voiceCommandMode}" was reset to ${settings.voiceCommandMode}.`);
  }
  if (['cpu', 'cuda'].includes(raw.whisperDevice)) settings.whisperDevice = raw.whisperDevice;
  if (!['windows', 'kokoro', 'omnivoice'].includes(settings.ttsEngine)) {
    if (raw.ttsEngine) log?.warn('settings load', `Unsupported voice engine "${raw.ttsEngine}" was reset to windows.`);
    settings.ttsEngine = 'windows';
  }
  if (!['auto', 'design', 'clone'].includes(settings.ttsOmniMode)) settings.ttsOmniMode = base.ttsOmniMode;
  if (!['windows', 'kokoro'].includes(settings.ttsFallbackEngine)) settings.ttsFallbackEngine = base.ttsFallbackEngine;
  // Older builds allowed a free-form description, but the model only accepts
  // its published tag vocabulary. Keep any recognised tags and drop the rest.
  settings.ttsOmniInstruct = normalizeOmniInstruct(settings.ttsOmniInstruct);
  if (!ASR_ENGINES.some((engine) => engine.id === settings.asrEngine)) {
    if (raw.asrEngine) log?.warn('settings load', `Unsupported speech engine "${raw.asrEngine}" was reset to ${base.asrEngine}.`);
    settings.asrEngine = base.asrEngine;
  }
  if (ASR_DEVICES.includes(raw.asrDevice)) settings.asrDevice = raw.asrDevice;
  if (!ASR_COMPUTE_TYPES.includes(settings.asrComputeType)) {
    if (raw.asrComputeType) log?.warn('settings load', `Unsupported ASR compute type "${raw.asrComputeType}" was reset to auto.`);
    settings.asrComputeType = base.asrComputeType;
  }
  if (!settings.asrLanguage) settings.asrLanguage = '';
  const storedChunkSeconds = Number(raw.asrChunkSeconds);
  if (raw.asrChunkSeconds !== undefined && Number.isFinite(storedChunkSeconds) && storedChunkSeconds >= 1 && storedChunkSeconds <= 120) {
    settings.asrChunkSeconds = storedChunkSeconds;
  } else {
    settings.asrChunkSeconds = base.asrChunkSeconds;
  }
  if (typeof raw.performancePreset === 'string' && Object.hasOwn(WHISPER_PRESETS, raw.performancePreset)) {
    settings.performancePreset = raw.performancePreset;
  }
  if (settings.performancePreset !== 'custom' && WHISPER_PRESETS[settings.performancePreset].model !== settings.whisperModel) {
    settings.performancePreset = 'custom';
  }
  if (['local', 'cloud'].includes(raw.sttProvider)) settings.sttProvider = raw.sttProvider;
  if (['local', 'cloud'].includes(raw.activeMode)) settings.activeMode = raw.activeMode;
  if (['island', 'notch'].includes(raw.overlayStyle)) settings.overlayStyle = raw.overlayStyle;
  // Phase I: island dwell knobs — only whitelisted values survive a load;
  // anything else falls back to the defaults set above.
  for (const [key, options] of Object.entries(ISLAND_DWELL_OPTIONS)) {
    const stored = Number(raw[key]);
    if (options.includes(stored)) settings[key] = stored;
  }
  for (const [key, options] of Object.entries(NOTCH_OPTIONS)) {
    if (typeof raw[key] === 'string' && options.includes(raw[key])) settings[key] = raw[key];
  }
  for (const [key, range] of [['notchScale', NOTCH_SCALE_RANGE], ['notchOffsetY', NOTCH_OFFSET_RANGE]]) {
    const stored = Number(raw[key]);
    if (raw[key] !== '' && raw[key] !== null && Number.isFinite(stored)) {
      settings[key] = Math.min(range[1], Math.max(range[0], Math.round(stored)));
    }
  }
  // Voice sliders were saved since the Kokoro release but never reloaded, so a
  // saved speed or volume silently reverted to 100% after a restart.
  for (const [key, range] of [
    ['ttsSpeed', [LIMITS.TTS_MIN_SPEED, LIMITS.TTS_MAX_SPEED]],
    ['ttsVolume', [LIMITS.TTS_MIN_VOLUME, LIMITS.TTS_MAX_VOLUME]]
  ]) {
    const stored = Number(raw[key]);
    if (raw[key] !== '' && raw[key] !== null && Number.isFinite(stored)) {
      settings[key] = Math.min(range[1], Math.max(range[0], stored));
    }
  }
  if (typeof raw.chatProvider === 'string' && Object.hasOwn(PROVIDERS, raw.chatProvider)) settings.chatProvider = raw.chatProvider;
  if (typeof raw.sttCloudProvider === 'string' && STT_CLOUD_PROVIDERS.includes(raw.sttCloudProvider)) settings.sttCloudProvider = raw.sttCloudProvider;
  else if (typeof raw.sttCloudProvider === 'string') log?.warn('settings load', `Unsupported transcription provider "${raw.sttCloudProvider}" was reset to ${settings.sttCloudProvider}.`);
  if (raw.fallbackProvider === 'none') settings.fallbackProvider = 'none';
  else if (typeof raw.fallbackProvider === 'string' && raw.fallbackProvider !== 'local' && Object.hasOwn(PROVIDERS, raw.fallbackProvider)) settings.fallbackProvider = raw.fallbackProvider;
  else if (typeof raw.fallbackProvider === 'string') log?.warn('settings load', `Invalid fallback provider "${raw.fallbackProvider}" was reset to ${settings.fallbackProvider}.`);
  if (typeof raw.lastCloudProvider === 'string' && raw.lastCloudProvider !== 'local' && Object.hasOwn(PROVIDERS, raw.lastCloudProvider)) settings.lastCloudProvider = raw.lastCloudProvider;
  else if (typeof raw.lastCloudProvider === 'string') log?.warn('settings load', `Invalid last cloud provider "${raw.lastCloudProvider}" was reset to ${settings.lastCloudProvider}.`);

  for (const key of ['dictationHotkey', 'agentHotkey']) {
    if (typeof raw[key] === 'string' && isValidHotkey(raw[key])) settings[key] = raw[key];
    else if (typeof raw[key] === 'string') log?.warn('settings load', `${key} value "${raw[key]}" is not supported; using ${settings[key]}.`);
  }
  if (settings.dictationHotkey === settings.agentHotkey) {
    log?.warn('settings load', 'Both modes used the same shortcut; Agent was reset to its default.');
    settings.agentHotkey = base.agentHotkey;
    if (settings.agentHotkey === settings.dictationHotkey) settings.dictationHotkey = base.dictationHotkey;
  }

  const settingsVersion = Number.isInteger(raw.settingsVersion) ? raw.settingsVersion : 1;
  if (settingsVersion < 2 && settings.whisperModel === 'large-v3') {
    settings.whisperModel = base.whisperModel;
    settings.whisperDevice = base.whisperDevice;
    settings.performancePreset = 'balanced';
    log?.info('settings load', `Migrated the old Whisper default to ${base.whisperModel} on ${base.whisperDevice}. Select large-v3 in Dictation to use it again.`);
  }
  if (settingsVersion < 3) {
    settings.ttsEngine = 'windows';
    settings.ttsVoice = 'af_heart';
    settings.ttsSpeed = 1.0;
    settings.ttsVolume = 1.0;
    settings.ttsGpu = false;
    settings.ttsAutoVoice = true;
    settings.ttsTier = null;
    settings.ttsModelVariant = 'quantized';
    settings.ttsBatterySaver = true;
    settings.ttsLatencyMs = 0;
    log?.info('settings load', 'Migrated to settingsVersion 3 with TTS defaults.');
  }
  if (settingsVersion < 4 && typeof raw.companionEnabled !== 'boolean') {
    settings.companionEnabled = true;
    log?.info('settings load', 'Migrated to settingsVersion 4 with the animated companion enabled.');
  }
  // Phase I: older files never stored the dwell knobs; anything stored
  // off-whitelist was already reset above, so this blocks only the defaults in
  // and records the migration.
  if (settingsVersion < 5 && Object.keys(ISLAND_DWELL_OPTIONS).some((key) => !ISLAND_DWELL_OPTIONS[key].includes(Number(raw[key])))) {
    for (const [key, options] of Object.entries(ISLAND_DWELL_OPTIONS)) {
      if (!options.includes(Number(raw[key]))) settings[key] = base[key];
    }
    log?.info('settings load', 'Migrated to settingsVersion 5 with the island dwell default timings.');
  }
  if (settingsVersion < 6) {
    for (const [key, options] of Object.entries(NOTCH_OPTIONS)) {
      if (!options.includes(raw[key])) settings[key] = base[key];
    }
    if (!Number.isFinite(Number(raw.notchScale))) settings.notchScale = base.notchScale;
    if (!Number.isFinite(Number(raw.notchOffsetY))) settings.notchOffsetY = base.notchOffsetY;
    if (typeof raw.companionFollow !== 'boolean') settings.companionFollow = base.companionFollow;
    log?.info('settings load', 'Migrated to settingsVersion 6 with the notch appearance defaults.');
  }
  if (settingsVersion < 7) {
    // Existing installs keep the bundled Whisper path exactly as it was; the
    // optional engines are opt-in and never download at startup.
    settings.asrEngine = base.asrEngine;
    settings.asrDevice = base.asrDevice;
    settings.asrComputeType = base.asrComputeType;
    settings.asrLanguage = base.asrLanguage;
    settings.asrWordTimestamps = base.asrWordTimestamps;
    settings.asrVad = base.asrVad;
    settings.asrChunkSeconds = base.asrChunkSeconds;
    log?.info('settings load', 'Migrated to settingsVersion 7 with the bundled Whisper speech engine selected.');
  }
  if (settingsVersion < 8) {
    // English is the default reply/transcription language. Engines that cannot
    // honour a language hint (Parakeet and Granite) are switched to Whisper so
    // English speech is not silently transcribed as another language.
    const engine = ASR_ENGINES.find((item) => item.id === settings.asrEngine) || ASR_ENGINES[0];
    if (!settings.asrLanguage) settings.asrLanguage = base.asrLanguage;
    if (settings.asrLanguage && engine.languageHint !== true) {
      settings.asrEngine = base.asrEngine;
      log?.info('settings load', `Migrated to settingsVersion 8: ${engine.label} ignores language hints, so the bundled Whisper engine is selected for English.`);
    } else {
      log?.info('settings load', 'Migrated to settingsVersion 8 with English as the default speech language.');
    }
  }
  // Read-only profiles keep this build's version in memory. writeJson refuses
  // to persist a lower version than the file on disk, so the file stays intact.
  settings.settingsVersion = base.settingsVersion;

  const activeAsrEngine = ASR_ENGINES.find((item) => item.id === settings.asrEngine) || ASR_ENGINES[0];
  if (settings.asrLanguage && activeAsrEngine.languageHint !== true) {
    log?.warn('settings load', `${activeAsrEngine.label} detects the language internally and ignores the speech language hint. Choose Whisper or Qwen3-ASR to force a language.`);
  }

  settings.providers = normalizeProviders(raw.providers, base.providers);
  if (!raw.providers?.local?.model && typeof raw.ollamaModel === 'string') {
    const legacyModel = raw.ollamaModel.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (legacyModel) {
      settings.providers.local.model = legacyModel;
      log?.info('settings load', `Migrated the old Ollama model setting to ${legacyModel}.`);
    }
  }
  settings.approval = { ...base.approval };
  if (raw.approval && typeof raw.approval === 'object') {
    for (const tool of Object.keys(settings.approval)) {
      if (typeof raw.approval[tool] === 'boolean') settings.approval[tool] = raw.approval[tool];
    }
  }
  settings.permissionMode = normalizePermissionMode(raw.permissionMode, base.permissionMode);
  settings.permissionCustom = normalizeCustomPermissions(raw.permissionCustom, base.permissionCustom);
  if (raw.permissionMode === undefined) {
    const legacy = legacyPermissionSettings(raw.approval);
    if (legacy) {
      settings.permissionMode = legacy.permissionMode;
      settings.permissionCustom = legacy.permissionCustom;
      log?.info('settings load', 'Migrated legacy per-tool approval switches to Custom permission mode.');
    }
  }
  settings.activeMode = settings.chatProvider === 'local' ? 'local' : 'cloud';
  if (settings.chatProvider !== 'local') settings.lastCloudProvider = settings.chatProvider;
  if (!settings.displayName) settings.displayName = userName;
  if (settings.communityUrl && normalizeUrl(settings.communityUrl)?.startsWith('https://') !== true) settings.communityUrl = '';
  const environmentChatUrl = String(process.env.CHAT_BASE_URL || '').trim();
  if (environmentChatUrl) {
    const url = normalizeProviderUrl(settings.chatProvider, environmentChatUrl);
    if (url) settings.providers[settings.chatProvider].url = url;
    else log?.warn('settings load', `CHAT_BASE_URL was ignored. ${BASE_URL_ERROR}`);
  }
  return settings;
}

function sanitizeSettingsPatch(value, current, isValidHotkey) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Settings payload is invalid.');
  const patch = {};
  for (const key of ['dictationHotkey', 'agentHotkey']) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== 'string' || !isValidHotkey(value[key])) throw new Error(`Choose a supported shortcut for ${key === 'dictationHotkey' ? 'Dictation' : 'Agent'}.`);
    patch[key] = value[key];
  }
  const nextDictation = patch.dictationHotkey || current.dictationHotkey;
  const nextAgent = patch.agentHotkey || current.agentHotkey;
  if (nextDictation === nextAgent) throw new Error('Dictation and Agent must use different shortcuts.');

  for (const key of ['dictationEnabled', 'agentEnabled', 'agentFullAccess', 'fallbackEnabled', 'startWithWindows', 'paused', 'historyEnabled', 'spokenReplies', 'companionEnabled', 'companionFollow', 'autoCheckUpdates', 'asrWordTimestamps', 'asrVad',
    'notchFx', 'companionAffection', 'mediaEqualizer', 'mediaArt', 'mediaTint']) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== 'boolean') throw new Error(`${key} must be true or false.`);
      patch[key] = value[key];
    }
  }
  if (value.mode !== undefined) {
    if (!['agent', 'dictation'].includes(value.mode)) throw new Error('Unknown assistant mode.');
    patch.mode = value.mode;
  }
  if (value.overlayStyle !== undefined) {
    if (!['island', 'notch'].includes(value.overlayStyle)) throw new Error('Overlay style must be Island or Notch.');
    patch.overlayStyle = value.overlayStyle;
  }
  for (const [key, options] of Object.entries(NOTCH_OPTIONS)) {
    if (value[key] === undefined) continue;
    if (!options.includes(value[key])) throw new Error(`${key} must be one of ${options.join(', ')}.`);
    patch[key] = value[key];
  }
  for (const [key, range] of [['notchScale', NOTCH_SCALE_RANGE], ['notchOffsetY', NOTCH_OFFSET_RANGE]]) {
    if (value[key] === undefined) continue;
    const stored = Number(value[key]);
    if (!Number.isFinite(stored) || stored < range[0] || stored > range[1]) {
      throw new Error(`${key} must be between ${range[0]} and ${range[1]}.`);
    }
    patch[key] = Math.round(stored);
  }
  // Phase I: island dwell knobs — strict whitelist on save so an out-of-range
  // or mistyped value breaks loudly on the dashboard instead of silently.
  for (const [key, options] of Object.entries(ISLAND_DWELL_OPTIONS)) {
    if (value[key] !== undefined) {
      if (!options.includes(value[key])) throw new Error(`${key} must be one of ${options.join(', ')}.`);
      patch[key] = value[key];
    }
  }
  if (value.performancePreset !== undefined) {
    if (typeof value.performancePreset !== 'string' || !Object.hasOwn(WHISPER_PRESETS, value.performancePreset)) {
      throw new Error('Whisper performance preset is invalid.');
    }
    patch.performancePreset = value.performancePreset;
    if (value.performancePreset !== 'custom') patch.whisperModel = WHISPER_PRESETS[value.performancePreset].model;
  }
  if (value.whisperModel !== undefined) {
    const text = String(value.whisperModel).trim();
    if (!text || text.length > 120) throw new Error('Model names must be between 1 and 120 characters.');
    if (value.performancePreset === undefined || value.performancePreset === 'custom') patch.whisperModel = text;
    if (value.performancePreset === undefined) patch.performancePreset = 'custom';
  }
  if (value.sttModel !== undefined) {
    const text = String(value.sttModel).trim();
    if (!text || text.length > 120) throw new Error('Model names must be between 1 and 120 characters.');
    patch.sttModel = text;
  }
  if (value.whisperDevice !== undefined) {
    if (!['cpu', 'cuda'].includes(value.whisperDevice)) throw new Error('Whisper device must be CPU or CUDA.');
    patch.whisperDevice = value.whisperDevice;
  }
  if (value.asrEngine !== undefined) {
    if (typeof value.asrEngine !== 'string' || !ASR_ENGINES.some((engine) => engine.id === value.asrEngine)) {
      throw new Error('Choose a supported speech engine.');
    }
    patch.asrEngine = value.asrEngine;
  }
  if (value.asrDevice !== undefined) {
    if (!ASR_DEVICES.includes(value.asrDevice)) throw new Error('Speech engine device must be Auto, CPU, or CUDA.');
    patch.asrDevice = value.asrDevice;
  }
  if (value.asrComputeType !== undefined) {
    const computeType = String(value.asrComputeType).trim().toLowerCase();
    if (!ASR_COMPUTE_TYPES.includes(computeType)) throw new Error(`Speech engine compute type must be one of ${ASR_COMPUTE_TYPES.join(', ')}.`);
    patch.asrComputeType = computeType;
  }
  if (value.asrLanguage !== undefined) {
    if (typeof value.asrLanguage !== 'string') throw new Error('Speech language must be text.');
    const language = value.asrLanguage.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    patch.asrLanguage = language;
  }
  for (const key of ['mediaInclude', 'mediaIgnore']) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== 'string') throw new Error(`${key} must be text.`);
    patch[key] = value[key].replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  }
  if (value.asrChunkSeconds !== undefined) {
    const chunkSeconds = Number(value.asrChunkSeconds);
    if (!Number.isFinite(chunkSeconds) || chunkSeconds < 1 || chunkSeconds > 120) {
      throw new Error('Speech chunk length must be between 1 and 120 seconds.');
    }
    patch.asrChunkSeconds = chunkSeconds;
  }
  if (value.sttProvider !== undefined) {
    if (!['local', 'cloud'].includes(value.sttProvider)) throw new Error('Transcription provider is invalid.');
    patch.sttProvider = value.sttProvider;
  }
  for (const key of ['chatProvider', 'sttCloudProvider', 'fallbackProvider', 'lastCloudProvider']) {
    if (value[key] === undefined) continue;
    if (key === 'fallbackProvider' && value[key] === 'none') {
      patch[key] = 'none';
      continue;
    }
    if (typeof value[key] !== 'string' || !Object.hasOwn(PROVIDERS, value[key])) throw new Error(`Unknown provider: ${value[key]}.`);
    if (key === 'sttCloudProvider' && !STT_CLOUD_PROVIDERS.includes(value[key])) {
      throw new Error('Cloud transcription supports OpenAI or Groq only.');
    }
    if (key !== 'chatProvider' && value[key] === 'local') {
      throw new Error(`${key} must be a cloud provider.`);
    }
    patch[key] = value[key];
  }
  if (value.activeMode !== undefined) {
    if (!['local', 'cloud'].includes(value.activeMode)) throw new Error('Provider mode is invalid.');
    patch.activeMode = value.activeMode;
  }
  if (value.microphoneId !== undefined) {
    if (typeof value.microphoneId !== 'string' || value.microphoneId.length > 300) throw new Error('Microphone selection is invalid.');
    patch.microphoneId = value.microphoneId;
  }
  if (value.ttsEngine !== undefined) {
    const v = value.ttsEngine;
    if (typeof v !== 'string' || !['kokoro', 'windows', 'omnivoice'].includes(v)) throw new Error(`ttsEngine must be kokoro, omnivoice, or windows.`);
    patch.ttsEngine = v;
  }
  if (value.ttsSpeed !== undefined) {
    if (typeof value.ttsSpeed !== 'number' || !Number.isFinite(value.ttsSpeed) || value.ttsSpeed < LIMITS.TTS_MIN_SPEED || value.ttsSpeed > LIMITS.TTS_MAX_SPEED) throw new Error(`ttsSpeed must be between ${LIMITS.TTS_MIN_SPEED} and ${LIMITS.TTS_MAX_SPEED}.`);
    patch.ttsSpeed = value.ttsSpeed;
  }
  if (value.ttsVolume !== undefined) {
    if (typeof value.ttsVolume !== 'number' || !Number.isFinite(value.ttsVolume) || value.ttsVolume < LIMITS.TTS_MIN_VOLUME || value.ttsVolume > LIMITS.TTS_MAX_VOLUME) throw new Error(`ttsVolume must be between ${LIMITS.TTS_MIN_VOLUME} and ${LIMITS.TTS_MAX_VOLUME}.`);
    patch.ttsVolume = value.ttsVolume;
  }
  if (value.ttsVoice !== undefined) {
    if (typeof value.ttsVoice !== 'string' || value.ttsVoice.length > 60) throw new Error('ttsVoice must be up to 60 characters.');
    patch.ttsVoice = String(value.ttsVoice).trim().slice(0, 60);
  }
  for (const key of ['ttsGpu', 'ttsAutoVoice', 'ttsBatterySaver']) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== 'boolean') throw new Error(`${key} must be true or false.`);
      patch[key] = value[key];
    }
  }
  if (value.ttsModelVariant !== undefined) {
    if (typeof value.ttsModelVariant !== 'string') throw new Error('ttsModelVariant must be a string.');
    const normalized = value.ttsModelVariant === 'int8' || value.ttsModelVariant === 'fp32' ? 'quantized' : value.ttsModelVariant;
    if (!['quantized'].includes(normalized)) throw new Error('ttsModelVariant must be quantized.');
    patch.ttsModelVariant = normalized;
  }
  if (value.ttsOmniMode !== undefined) {
    if (!['auto', 'design', 'clone'].includes(value.ttsOmniMode)) throw new Error('OmniVoice mode must be auto, design, or clone.');
    patch.ttsOmniMode = value.ttsOmniMode;
  }
  if (value.ttsFallbackEngine !== undefined) {
    if (!['windows', 'kokoro'].includes(value.ttsFallbackEngine)) throw new Error('The voice fallback must be Windows or Kokoro.');
    patch.ttsFallbackEngine = value.ttsFallbackEngine;
  }
  for (const [key, max] of [['ttsOmniInstruct', 400], ['ttsOmniRefText', 400], ['ttsOmniLanguage', 40]]) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== 'string') throw new Error(`${key} must be text.`);
    const cleaned = value[key].replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
    patch[key] = key === 'ttsOmniInstruct' ? normalizeOmniInstruct(cleaned) : cleaned;
  }
  if (value.ttsOmniRefAudio !== undefined) {
    if (typeof value.ttsOmniRefAudio !== 'string' || value.ttsOmniRefAudio.length > 1024) throw new Error('The reference audio path must be up to 1024 characters.');
    const file = value.ttsOmniRefAudio.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (file && !path.isAbsolute(file)) throw new Error('Choose the reference audio file with the file picker.');
    patch.ttsOmniRefAudio = file;
  }
  if (value.ttsTier !== undefined) {
    if (!value.ttsTier || typeof value.ttsTier !== 'string' || value.ttsTier.length > 20) throw new Error('ttsTier must be a short string or null.');
    patch.ttsTier = value.ttsTier.slice(0, 20);
  }
  if (value.displayName !== undefined) {
    if (typeof value.displayName !== 'string') throw new Error('Display name must be text.');
    const name = value.displayName.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LIMITS.MAX_PROFILE_NAME_CHARS);
    patch.displayName = name || current.displayName;
  }
  if (value.communityUrl !== undefined) {
    if (typeof value.communityUrl !== 'string' || value.communityUrl.length > LIMITS.MAX_COMMUNITY_URL_CHARS) throw new Error('Community URL is too long.');
    const url = value.communityUrl.trim();
    if (url) {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error('Community URL must be a valid HTTPS address.');
      }
      if (parsed.protocol !== 'https:') throw new Error('Community URL must use HTTPS.');
      if (parsed.username || parsed.password) throw new Error('Community URL cannot contain credentials.');
      patch.communityUrl = parsed.href;
    } else {
      patch.communityUrl = '';
    }
  }
  if (value.approval !== undefined) {
    if (!value.approval || typeof value.approval !== 'object' || Array.isArray(value.approval)) throw new Error('Approval rules are invalid.');
    patch.approval = { ...current.approval };
    for (const tool of Object.keys(patch.approval)) {
      if (typeof value.approval[tool] === 'boolean') patch.approval[tool] = value.approval[tool];
    }
  }
  if (value.permissionMode !== undefined) {
    if (!isValidPermissionMode(value.permissionMode)) throw new Error('Permission mode is invalid.');
    patch.permissionMode = value.permissionMode;
  }
  if (value.voiceCommandMode !== undefined) {
    if (!VOICE_COMMAND_MODE_IDS.has(value.voiceCommandMode)) throw new Error('Voice command mode is invalid.');
    patch.voiceCommandMode = value.voiceCommandMode;
  }
  if (value.permissionCustom !== undefined) {
    if (!value.permissionCustom || typeof value.permissionCustom !== 'object' || Array.isArray(value.permissionCustom)) {
      throw new Error('Custom permission rules are invalid.');
    }
    for (const [category, allowed] of Object.entries(value.permissionCustom)) {
      if (!Object.hasOwn(current.permissionCustom || {}, category)) throw new Error(`Unknown permission category: ${category}.`);
      if (typeof allowed !== 'boolean') throw new Error(`Custom permission for ${category} must be true or false.`);
    }
    patch.permissionCustom = normalizeCustomPermissions(value.permissionCustom, current.permissionCustom);
  }
  if (value.providers !== undefined) {
    if (!value.providers || typeof value.providers !== 'object' || Array.isArray(value.providers)) throw new Error('Provider settings are invalid.');
    const providers = structuredClone(current.providers);
    for (const [name, config] of Object.entries(value.providers)) {
      if (!Object.hasOwn(PROVIDERS, name)) continue;
      if (!config || typeof config !== 'object') throw new Error(`Provider settings for ${name} are invalid.`);
      if (config.url !== undefined) {
        const url = normalizeProviderUrl(name, config.url);
        if (!url) throw new Error(BASE_URL_ERROR);
        providers[name].url = url;
      }
      if (config.model !== undefined) {
        const model = String(config.model).trim();
        if (!model || model.length > 200) throw new Error(`Model name for ${name} is invalid.`);
        providers[name].model = model;
      }
    }
    patch.providers = providers;
  }
  return patch;
}

function loadHistory(log) {
  const raw = readJson('history.json', [], log);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((turn) => turn && typeof turn === 'object' && typeof turn.said === 'string' && typeof turn.did === 'string')
    .slice(0, LIMITS.MAX_TURNS)
    .map((turn) => ({
      time: Number.isNaN(Date.parse(turn.time)) ? new Date().toISOString() : turn.time,
      said: turn.said.slice(0, LIMITS.MAX_TRANSCRIPT_CHARS),
      did: turn.did.slice(0, LIMITS.MAX_TRANSCRIPT_CHARS)
    }));
}

function loadMemory(log) {
  const raw = readJson('memory.json', [], log);
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry) => typeof entry === 'string').slice(-LIMITS.MAX_MEMORY_ENTRIES).map((entry) => entry.slice(0, LIMITS.MAX_MEMORY_CHARS));
}

module.exports = {
  userFile,
  readJson,
  writeJson,
  readSecrets,
  writeSecrets,
  BASE_URL_ERROR,
  normalizeUrl,
  normalizeProviderUrl,
  loadSettings,
  sanitizeSettingsPatch,
  getProfileGuard,
  settingsProfileMessage,
  SettingsProfileNewerError,
  loadHistory,
  loadMemory
};
