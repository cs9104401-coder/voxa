'use strict';

const api = window.voiceAgent;
const updaterApi = window.voxa?.updater;
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const WHISPER_MODELS = [
  { id: 'tiny', label: 'Tiny', sizeBytes: 75525797 },
  { id: 'base', label: 'Base', sizeBytes: 145466455 },
  { id: 'small', label: 'Small', sizeBytes: 484190939 },
  { id: 'medium', label: 'Medium', sizeBytes: 1530000000 },
  { id: 'large-v3-turbo', label: 'Large v3 Turbo', sizeBytes: 1620000000 },
  { id: 'large-v3', label: 'Large v3', sizeBytes: 3090000000 }
];
const WHISPER_PRESETS = {
  fast: { label: 'Fast', model: 'base', description: 'Lower latency and a smaller download.' },
  balanced: { label: 'Balanced', model: 'small', description: 'Good everyday speed and accuracy.' },
  accurate: { label: 'Accurate', model: 'large-v3', description: 'Best accuracy with the largest download.' },
  custom: { label: 'Custom', model: '', description: 'Choose any installed or downloadable model.' }
};
const ASR_ENGINE_FALLBACK = [
  { id: 'whisper', label: 'Whisper (bundled)', backend: 'faster-whisper', sizeBytes: 0, languageHint: true, deviceHint: 'Uses the Whisper model and compute setting below. Supports a language hint.' },
  { id: 'parakeet-tdt-0.6b-v3', label: 'NVIDIA Parakeet TDT 0.6B v3', backend: 'transformers-tdt', sizeBytes: 2508311120, languageHint: false, deviceHint: '25 European languages, detected internally. The language hint is ignored. Token timestamps; no language label.' },
  { id: 'qwen3-asr-1.7b', label: 'Qwen3-ASR 1.7B', backend: 'qwen-asr', sizeBytes: 4700000000, languageHint: true, deviceHint: '30 languages with automatic detection, long-form input, and an optional language hint.' },
  { id: 'granite-speech-5.0-470m-turboctc', label: 'IBM Granite Speech 5.0 470M TurboCTC', backend: 'granite-transformers', sizeBytes: 946311576, languageHint: false, deviceHint: 'Compact multilingual CTC model. It detects the language internally; the hint is ignored. Text only.' }
];
// OmniVoice runtime status lives outside `data` because it is only fetched
// when the dictation page is open or the engine card is chosen.
const omniState = { gpu: null, status: null, checking: false, log: '' };
// OmniVoice rejects free-form descriptions and only accepts its published tag
// vocabulary. Keep this list in sync with OMNI_INSTRUCT_TAGS in constants.cjs.
const OMNI_INSTRUCT_GROUPS = [
  { label: 'Voice', tags: ['female', 'male'] },
  { label: 'Age', tags: ['child', 'teenager', 'young adult', 'middle-aged', 'elderly'] },
  { label: 'Pitch', tags: ['very low pitch', 'low pitch', 'moderate pitch', 'high pitch', 'very high pitch'] },
  { label: 'Accent', tags: ['american accent', 'australian accent', 'british accent', 'canadian accent', 'chinese accent', 'indian accent', 'japanese accent', 'korean accent', 'portuguese accent', 'russian accent'] },
  { label: 'Style', tags: ['whisper'] }
];
const OMNI_INSTRUCT_ORDER = OMNI_INSTRUCT_GROUPS.flatMap((group) => group.tags);
// Kokoro voice catalogue and language labels come from lib/tts-text.cjs over
// app:state, so the dashboard never keeps a duplicate list.
function ttsVoiceOptions(selected) {
  // Group voices by language, emit <optgroup> per group.
  const voices = Array.isArray(data.ttsVoices) ? data.ttsVoices : [];
  const labels = data.ttsLanguages || {};
  const groups = new Map();
  for (const v of voices) {
    if (!groups.has(v.lang)) groups.set(v.lang, []);
    groups.get(v.lang).push(v);
  }
  return [...groups.entries()].map(([lang, groupVoices]) => {
    const groupLabel = labels[lang] || lang;
    const opts = groupVoices.map((v) => `<option value="${esc(v.id)}" ${selected === v.id ? 'selected' : ''}>${esc(v.shortLabel || v.label)}</option>`).join('');
    return `<optgroup label="${esc(groupLabel)}">${opts}</optgroup>`;
  }).join('');
}

function updateTtsVoiceSelect() {
  const engine = $('#ttsEngine');
  const voice = $('#ttsVoice');
  if (!engine || !voice) return;
  voice.disabled = engine.value !== 'kokoro';
  // Update voice options when engine changes to match current selection
  if (engine.value === 'kokoro' && voice.disabled) {
    voice.innerHTML = ttsVoiceOptions(settings.ttsVoice || 'af_heart');
  }
}

const PERMISSION_MODES = [
  ['ask', 'Ask Every Time', 'Show an approval prompt before every desktop action.'],
  ['routine', 'Allow Routine Actions', 'Open files, folders, apps, and websites without repeated prompts. Sensitive actions still ask.'],
  ['custom', 'Custom', 'Choose which routine action categories Voxa may use without asking.']
];
const VOICE_COMMAND_MODES = [
  ['smart', 'Smart', 'Answer plain questions directly; attach desktop tools only to task-like commands.'],
  ['always', 'Always', 'Send every agent command to the model with desktop tools attached.']
];
const PERMISSION_CATEGORIES = [
  ['open_files', 'Open files', 'Open documents and media from your user folders.'],
  ['open_folders', 'Open folders', 'Navigate to ordinary folders inside Home, Desktop, Documents, Downloads, Pictures, Music, or Videos.'],
  ['launch_apps', 'Launch applications', 'Start apps discovered from the Start menu.'],
  ['close_apps', 'Close applications', 'Close apps, including minimized, background, and Store apps.'],
  ['browse_web', 'Open websites and search', 'Open HTTPS pages and run Google searches.'],
  ['read_files', 'Read files in your folders', 'Read text from non-sensitive files in your user folders.'],
  ['save_notes', 'Save memory notes', 'Save a short note when you explicitly ask Voxa to remember it.']
];
const SENSITIVE_PERMISSION_LABELS = [
  'Typing text, sending messages, or submitting forms',
  'Sending keyboard shortcuts',
  'Running scripts or downloaded executables',
  'Deleting or overwriting files',
  'Running administrator-level commands',
  'Accessing credentials or changing security settings'
];

let data = { settings: {} };
let settings = {};
let updaterStatus = { state: 'idle' };
let activePage = 'dashboard';
let historyQuery = '';
let logQuery = '';
let settingsDirty = false;
let toastTimer = null;
let monitorActive = false;
let micTestRunning = false;
let gallerySlowMotion = false;
let galleryLoop = false;
let gallerySequenceToken = 0;
let gallerySequenceRunning = false;
let healthRefreshTimer = null;
let healthRefreshBusy = false;
let logsCursor = '';
let logsHasMore = false;
let logsTotal = 0;
let logFilterTimer = null;
let historyReady = false;
let userMenuWired = false;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

function note(text) {
  const toast = $('#toast');
  if (!toast) return;
  toast.textContent = String(text || '');
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 3200);
}

function friendlyError(error, fallback = 'Something went wrong.') {
  let message = String(error?.message || error || fallback).split(/\r?\n/)[0].trim();
  message = message.replace(/^Error invoking remote method '[^']*':\s*/i, '');
  message = message.replace(/^(?:Error|TypeError|RangeError|ReferenceError):\s*/i, '');
  if (/fetch failed|failed to fetch/i.test(message)) {
    return 'Could not reach the server. Check the base URL and that the service is running.';
  }
  if (/Community URL must use HTTPS/i.test(message)) {
    return 'Community URL must start with https://.';
  }
  return message || fallback;
}

function endpointLabel(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    url.username = '';
    url.password = '';
    return url.href.replace(/\/$/, '');
  } catch {
    return raw;
  }
}

function modelListMessage(provider, endpoint, error) {
  const where = endpoint ? ` at ${endpoint}` : ` for ${providerLabel(provider)}`;
  return `Couldn't load models${where}. ${friendlyError(error, 'The provider did not respond.')}`;
}

function icon(path) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
}

function chip(text, kind = '') {
  return `<span class="badge ${kind}">${esc(text)}</span>`;
}

function countLabel(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

const FREELLMAPI_PROVIDER = 'freellmapi';
const FREELLMAPI_RECOMMENDED = ['auto', 'auto:fast', 'auto:smart'];
const modelMemory = new Map();
const comboStates = new WeakMap();

function providerLabel(name) {
  return ({
    local: 'Local',
    freellmapi: 'FreeLLMAPI',
    openai: 'OpenAI',
    groq: 'Groq',
    gemini: 'Gemini',
    anthropic: 'Anthropic',
    custom: 'Custom'
  })[name] || String(name || 'Agent');
}

function providerNeedsKey(name) {
  return name !== 'local' && name !== FREELLMAPI_PROVIDER;
}

// FreeLLMAPI accepts a unified key optionally at the app level, but current
// builds require it on /v1; send it whenever one is saved or typed.
function providerUsesKey(name) {
  return name !== 'local';
}

function providerKeyPlaceholder(name, keySaved) {
  if (keySaved) return 'Saved securely · enter to replace';
  if (name === FREELLMAPI_PROVIDER) return 'Paste unified key (or leave blank if keyless)';
  return providerNeedsKey(name) ? 'Required' : 'Not needed for this provider';
}

function isCloudProvider(name) {
  return Boolean(name && name !== 'none' && !['local', FREELLMAPI_PROVIDER].includes(name));
}

function asrEngines() {
  const source = Array.isArray(data.asrEngines) && data.asrEngines.length ? data.asrEngines : ASR_ENGINE_FALLBACK;
  return source.map((engine) => ({
    ...engine,
    id: String(engine.id || ''),
    label: String(engine.label || engine.id || ''),
    backend: String(engine.backend || ''),
    deviceHint: String(engine.deviceHint || engine.notes || ''),
    languageHint: engine.languageHint === true,
    sizeBytes: Number(engine.sizeBytes ?? engine.approx_size_bytes) || 0
  })).filter((engine) => engine.id);
}

function asrEngineInfo(id) {
  return asrEngines().find((engine) => engine.id === id)
    || asrEngines().find((engine) => engine.id === 'whisper')
    || ASR_ENGINE_FALLBACK[0];
}

function savedAsrEngine() {
  return settings.asrEngine || 'whisper';
}

function optionalAsrSelected() {
  return settings.sttProvider !== 'cloud' && savedAsrEngine() !== 'whisper';
}

function asrBadge(status = {}) {
  const state = String(status.status || '');
  if (state === 'ready') return { text: 'Ready', kind: 'good' };
  if (state === 'downloading') {
    const percent = status.progress?.percent;
    return { text: percent == null ? 'Downloading' : `${percent}%`, kind: status.progress?.stalled ? 'bad' : 'info' };
  }
  if (state === 'loading' || state === 'preparing') return { text: 'Loading', kind: 'info' };
  if (state === 'error') return { text: 'Error', kind: 'bad' };
  if (state === 'mismatch') return { text: 'Mismatch', kind: 'bad' };
  if (state === 'canceled') return { text: 'Canceled', kind: 'info' };
  if (state === 'idle') return { text: 'Idle', kind: 'info' };
  if (state === 'stopped') return { text: 'Stopped', kind: 'info' };
  return { text: 'Unknown', kind: 'info' };
}

function asrChipStatus(status = {}) {
  const badge = asrBadge(status);
  return {
    text: `Speech ${badge.text}`,
    kind: badge.kind,
    title: status.message || 'Optional speech engine status.'
  };
}

function speechChipStatus() {
  if (!optionalAsrSelected()) return serviceStatus(data.health?.whisper, 'Whisper');
  return asrChipStatus(data.health?.asr || {});
}

function serviceStatus(service = {}, name) {
  if (service.status === 'downloading') {
    const percent = service.progress?.percent;
    const stalled = Boolean(service.progress?.stalled);
    return {
      text: stalled ? `${name} Download stalled` : percent == null ? `${name} Downloading` : `${name} Downloading ${percent}%`,
      kind: stalled ? 'bad' : 'info',
      title: service.message || `Downloading ${service.model || name}.`
    };
  }
  if (service.status === 'loading') {
    return { text: `${name} Loading`, kind: 'info', title: service.message || `Loading ${service.model || name}.` };
  }
  if (service.ok) return { text: `${name} Ready`, kind: 'good', title: service.message || '' };
  if (service.status === 'mismatch') {
    return { text: `${name} Mismatch`, kind: 'bad', title: service.message || '' };
  }
  if (service.status === 'error') {
    return { text: `${name} Error`, kind: 'bad', title: service.message || '' };
  }
  return { text: `${name} Offline`, kind: 'bad', title: service.message || '' };
}

function formatBytes(value, empty = 'Unknown size') {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return empty;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

function formatSpeed(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB/s`;
}

function whisperCatalog() {
  const health = data.health?.whisper;
  const source = Array.isArray(health?.models) && health.models.length ? health.models : null;
  if (source) {
    return source.map((item) => ({
      id: String(item.id || ''),
      label: String(item.label || item.id || ''),
      sizeBytes: Number(item.sizeBytes ?? item.size_bytes) || 0,
      downloaded: typeof item.downloaded === 'boolean' ? item.downloaded : null,
      active: Boolean(item.active),
      status: String(item.status || '')
    })).filter((item) => item.id);
  }
  return WHISPER_MODELS.map((item) => ({
    ...item,
    downloaded: null,
    active: false,
    status: 'Unknown'
  }));
}

function whisperPresetForSelection(model) {
  const current = settings.performancePreset;
  if (current && current !== 'custom' && WHISPER_PRESETS[current]?.model === model) return current;
  return 'custom';
}

function healthChip(id, status) {
  return `<span id="${esc(id)}" class="badge ${status.kind}" title="${esc(status.title)}">${esc(status.text)}</span>`;
}

function updateHealthBadges() {
  const provider = settings.chatProvider || 'local';
  const chatService = data.health?.chat || data.health?.ollama;
  const statuses = {
    healthOllama: serviceStatus(chatService, provider === 'local' ? 'Ollama' : providerLabel(provider)),
    healthWhisper: speechChipStatus(),
    settingsHealthOllama: serviceStatus(data.health?.ollama, 'Ollama'),
    settingsHealthWhisper: speechChipStatus()
  };
  for (const [id, status] of Object.entries(statuses)) {
    const element = document.getElementById(id);
    if (!element) continue;
    element.textContent = status.text;
    element.className = `badge ${status.kind}`;
    element.title = status.title;
  }
}

function whisperProgressState(service = {}) {
  const status = service.status;
  if (!['downloading', 'loading'].includes(status)) {
    return { visible: false, status, percent: null, text: '', stalled: false, cancellable: false };
  }
  const progress = service.progress || {};
  const raw = progress.percent == null ? NaN : Number(progress.percent);
  const percent = status === 'loading' ? null : Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : null;
  const stalled = Boolean(progress.stalled);
  const speed = formatSpeed(progress.speedBps);
  const detail = Number(progress.totalBytes) > 0
    ? `${formatBytes(progress.downloadedBytes, '0 MB')} of ${formatBytes(progress.totalBytes)}`
    : '';
  let text = service.message || (status === 'loading' ? 'Loading the speech model…' : 'Downloading the speech model…');
  if (status === 'downloading' && detail) text += ` · ${detail}`;
  if (!stalled && speed) text += ` · ${speed}`;
  if (stalled) text += ' · No progress for 60 seconds. Retry or cancel.';
  return {
    visible: true,
    status,
    percent,
    text,
    stalled,
    cancellable: status === 'downloading' || status === 'loading'
  };
}

function whisperProgressRow() {
  return `<div class="row download-row" id="whisperProgressRow" hidden>
    <span class="row-icon">${icon('M12 3v12m0 0 4-4m-4 4-4-4M5 21h14')}</span>
    <div class="row-main"><b>Speech model</b><small id="whisperProgressText">Preparing the model…</small><div class="progress-track"><i id="whisperProgressBar"></i></div></div>
    <div class="row-side"><span id="whisperProgressPercent" class="badge info">Working</span><button class="button" data-action="whisper-cancel" hidden>Cancel</button><button class="button" data-action="whisper-retry" hidden>Retry</button></div>
  </div>`;
}

function whisperProgressPanel() {
  return `<div class="whisper-download" id="dictationWhisperProgress" hidden>
    <div class="row-side" style="justify-content:space-between"><b>Whisper model</b><span class="badge info" id="dictationWhisperPercent">Working</span></div>
    <div class="progress-track"><i id="dictationWhisperBar"></i></div>
    <small class="card-note" id="dictationWhisperText"></small>
    <div class="row-side" style="justify-content:flex-end;margin-top:10px"><button class="button" data-action="whisper-cancel" hidden>Cancel</button><button class="button primary" data-action="whisper-retry" hidden>Retry</button></div>
  </div>`;
}

function kokoroProgressPanel() {
  return `<div class="whisper-download" id="dictationKokoroProgress" hidden>
    <div class="row-side" style="justify-content:space-between"><b>Kokoro model</b><span class="badge info" id="dictationKokoroPercent">Working</span></div>
    <div class="progress-track"><i id="dictationKokoroBar"></i></div>
    <small class="card-note" id="dictationKokoroText"></small>
  </div>`;
}

const KOKORO_HEALTH_TIMEOUT_MS = 2000;

// Map the main-process readiness payload onto the three states the card
// promises: Not downloaded, Downloaded, Error. Active downloads are the one
// transient exception so progress stays honest while the bytes arrive.
function kokoroCardState(raw) {
  const status = raw && typeof raw === 'object' ? raw : {};
  const kind = String(status.status || '').toLowerCase();
  const modelReady = status.modelReady === true;
  const voiceReady = status.voiceReady === true;
  const errorText = String(status.error || '').trim();
  if (kind === 'downloading' || kind === 'loading') {
    return {
      label: 'Downloading',
      tone: 'info',
      meta: kind === 'loading' ? 'Loading the model files…' : 'Downloading the model files…',
      note: 'Keep Voxa open while the download finishes.',
      action: 'none',
      cancel: true
    };
  }
  if ((modelReady && voiceReady) || kind === 'downloaded' || kind === 'ready') {
    return {
      label: 'Downloaded',
      tone: 'good',
      meta: 'Model and voice pack are ready.',
      note: 'Kokoro can speak replies on this device.',
      action: 'none',
      cancel: false
    };
  }
  if (kind === 'error' || kind === 'unreachable' || errorText) {
    return {
      label: 'Error',
      tone: 'bad',
      meta: errorText || 'Could not read the model status.',
      note: 'Retry the download or check the AppData/kokoro folder.',
      action: 'retry',
      cancel: false
    };
  }
  if (kind === 'not-downloaded' || kind === 'needs-consent') {
    return {
      label: 'Not downloaded',
      tone: 'neutral',
      meta: 'Model files are not downloaded yet.',
      note: 'One-time download required for natural voice replies.',
      action: 'download',
      cancel: false
    };
  }
  return {
    label: 'Error',
    tone: 'bad',
    meta: 'Could not read the model status.',
    note: 'Try again or reopen Settings.',
    action: 'retry',
    cancel: false
  };
}

function updateKokoroCard() {
  const badge = document.getElementById('kokoroStatusBadge');
  if (!badge) return;
  const state = kokoroCardState(data.health?.kokoro);
  badge.textContent = state.label;
  badge.className = `badge ${state.tone}`;
  const meta = document.getElementById('kokoroSelectedMeta');
  if (meta) meta.textContent = state.meta;
  const actionNote = document.getElementById('kokoroActionNote');
  if (actionNote) actionNote.textContent = state.note;
  const action = document.getElementById('kokoroAction');
  if (action) {
    action.hidden = state.action === 'none';
    action.textContent = state.action === 'retry' ? 'Retry download' : 'Download model';
  }
  const cancel = document.getElementById('kokoroCancel');
  if (cancel) cancel.hidden = !state.cancel;
}

// ─── OmniVoice status, GPU probe, and setup ─────────────────────────────────
function omniBadgeState() {
  const status = omniState.status;
  if (!status) return { label: 'Checking', tone: 'info', note: 'Reading the local runtime…' };
  if (status.setupRunning) return { label: 'Setting up', tone: 'info', note: 'Downloading Python packages and model weights.' };
  if (!status.installed) return { label: 'Setup needed', tone: 'neutral', note: 'Install the isolated runtime once to use OmniVoice.' };
  if (!status.modelReady) return { label: 'Model missing', tone: 'neutral', note: 'The runtime is installed but the model weights are missing.' };
  const health = status.health || {};
  if (health.status === 'ready') return { label: 'Ready', tone: 'good', note: `Running on ${health.device || 'the selected device'} at ${health.sample_rate || 24000} Hz.` };
  if (health.status === 'loading') return { label: 'Loading', tone: 'info', note: health.load_error || 'The model is loading on first use.' };
  if (health.status === 'error') return { label: 'Error', tone: 'bad', note: health.load_error || 'The model could not load.' };
  if (health.status === 'port-in-use') return { label: 'Port busy', tone: 'bad', note: `Port ${status.port || 8765} is used by another service.` };
  if (status.running) return { label: 'Starting', tone: 'info', note: 'Waiting for the local server to become ready.' };
  return { label: 'Stopped', tone: 'neutral', note: 'It starts automatically the next time a reply is spoken.' };
}

function updateOmniUi() {
  const badge = document.getElementById('omniStatusBadge');
  if (!badge) return;
  const state = omniBadgeState();
  badge.textContent = state.label;
  badge.className = `badge ${state.tone}`;
  const note = document.getElementById('omniStatusNote');
  if (note) note.textContent = omniState.status?.error || state.note;
  const gpu = document.getElementById('omniGpuNote');
  if (gpu) {
    if (!omniState.gpu) {
      gpu.textContent = 'Checking for an NVIDIA GPU…';
      gpu.className = 'card-note';
    } else if (omniState.gpu.detected && omniState.gpu.gpus?.length) {
      const first = omniState.gpu.gpus[0];
      const memory = first.memoryMb ? ` · ${Math.round(first.memoryMb / 1024)} GB VRAM` : '';
      gpu.textContent = `CUDA GPU: ${first.name}${memory}. Speech starts after the reply's first sentence.`;
      gpu.className = 'card-note';
    } else {
      gpu.textContent = 'No NVIDIA CUDA GPU detected. OmniVoice will run on CPU and can be very slow; Kokoro is a lighter choice.';
      gpu.className = 'card-note omni-warning';
    }
  }
  const setup = document.getElementById('omniSetup');
  if (setup) {
    setup.textContent = omniState.status?.installed && omniState.status?.modelReady ? 'Re-run setup' : 'Set up OmniVoice';
    setup.disabled = omniState.checking || Boolean(omniState.status?.setupRunning);
  }
  const cancel = document.getElementById('omniSetupCancel');
  if (cancel) cancel.hidden = !omniState.status?.setupRunning;
  const log = document.getElementById('omniSetupLog');
  if (log) {
    log.hidden = !omniState.log;
    log.textContent = omniState.log;
  }
}

async function refreshOmniStatus() {
  if (omniState.checking) return;
  if (!api.omnivoiceStatus) return;
  omniState.checking = true;
  updateOmniUi();
  try {
    const [status, gpu] = await Promise.all([
      api.omnivoiceStatus(),
      api.omnivoiceProbe ? api.omnivoiceProbe() : Promise.resolve(null)
    ]);
    if (status) omniState.status = status;
    if (gpu) omniState.gpu = gpu;
  } catch (error) {
    omniState.status = { ...(omniState.status || {}), error: error.message || 'Could not read the OmniVoice status.' };
  } finally {
    omniState.checking = false;
    updateOmniUi();
  }
}

async function chooseOmniReference() {
  if (!api.chooseOmnivoiceRefAudio) return;
  try {
    const file = await api.chooseOmnivoiceRefAudio();
    if (!file) return;
    const input = document.getElementById('ttsOmniRefAudio');
    if (input) input.value = file;
    settingsDirty = true;
  } catch (error) {
    showTtsNotice(error.message || 'Could not choose the reference audio.', 'warn');
  }
}

async function setupOmniVoice() {
  if (!api.omnivoiceSetup) return;
  omniState.log = '';
  omniState.status = { ...(omniState.status || {}), setupRunning: true };
  updateOmniUi();
  try {
    const result = await api.omnivoiceSetup();
    if (result?.ok === false && result.message) showTtsNotice(result.message, 'warn');
    else showTtsNotice('OmniVoice runtime installed. The model is ready to load.', 'good');
  } catch (error) {
    showTtsNotice(error.message || 'OmniVoice setup failed. Check Logs for details.', 'warn');
  } finally {
    omniState.status = { ...(omniState.status || {}), setupRunning: false };
    await refreshOmniStatus();
  }
}

let ttsNoticeTimer = null;
function showTtsNotice(message, level = 'warn') {
  const notice = document.getElementById('ttsNotice');
  if (!notice) return;
  notice.textContent = String(message || '');
  notice.className = `tts-notice ${level}`;
  notice.hidden = !message;
  clearTimeout(ttsNoticeTimer);
  if (message) ttsNoticeTimer = setTimeout(() => { notice.hidden = true; }, 12000);
}

function updateTtsEngineCards({ probe = false } = {}) {
  const engine = document.getElementById('ttsEngine')?.value || settings.ttsEngine || 'windows';
  for (const card of $$('[data-tts-engine]')) {
    const active = card.dataset.ttsEngine === engine;
    card.classList.toggle('is-active', active);
    card.setAttribute('aria-checked', active ? 'true' : 'false');
  }
  const voice = document.getElementById('ttsVoice');
  if (voice) voice.disabled = engine !== 'kokoro';
  const omniPanel = document.getElementById('ttsOmniPanel');
  if (omniPanel) omniPanel.hidden = engine !== 'omnivoice';
  const kokoroCard = document.getElementById('kokoroModelCard');
  if (kokoroCard) kokoroCard.hidden = engine !== 'kokoro';
  if (engine === 'omnivoice' && (probe || !omniState.status)) void refreshOmniStatus();
}

function updateOmniModePanels() {
  const mode = document.getElementById('ttsOmniMode')?.value || settings.ttsOmniMode || 'auto';
  const instruct = document.getElementById('ttsOmniInstructWrap');
  if (instruct) instruct.hidden = mode !== 'design';
  const clone = document.getElementById('ttsOmniCloneWrap');
  if (clone) clone.hidden = mode !== 'clone';
  updateOmniInstructPreview();
}

function omniInstructSelection() {
  const input = document.getElementById('ttsOmniInstruct');
  const value = String(input?.value || '');
  return new Set(value.split(',').map((part) => part.trim()).filter(Boolean));
}

function updateOmniInstructPreview() {
  const selected = omniInstructSelection();
  for (const chip of $$('[data-omni-tag]')) {
    chip.setAttribute('aria-pressed', selected.has(chip.dataset.omniTag) ? 'true' : 'false');
  }
  const preview = document.getElementById('ttsOmniInstructPreview');
  if (preview) {
    const tags = OMNI_INSTRUCT_ORDER.filter((tag) => selected.has(tag));
    preview.textContent = tags.length
      ? `Design: ${tags.join(' · ')}`
      : 'No tags selected. OmniVoice will choose an automatic voice.';
  }
}

function toggleOmniInstructTag(tag) {
  const input = document.getElementById('ttsOmniInstruct');
  if (!input || !OMNI_INSTRUCT_ORDER.includes(tag)) return;
  const selected = omniInstructSelection();
  if (selected.has(tag)) selected.delete(tag);
  else selected.add(tag);
  input.value = OMNI_INSTRUCT_ORDER.filter((item) => selected.has(item)).join(', ');
  updateOmniInstructPreview();
  settingsDirty = true;
}


// A missing IPC handler, a wedged prompt, or a renderer thrown before the
// reply must not leave the card on "Checking" forever. The timeout turns any
// non-answer into the explicit Error state.
async function fetchKokoroHealth(timeoutMs = KOKORO_HEALTH_TIMEOUT_MS) {
  let timer;
  try {
    const health = await Promise.race([
      api.ttsHealth(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Model status check timed out.')), timeoutMs);
      })
    ]);
    if (!health || typeof health !== 'object') {
      return { status: 'error', error: 'The app returned an empty model status.' };
    }
    return health;
  } catch (error) {
    console.error('Kokoro health check failed', error);
    return { status: 'error', error: error?.message || 'Could not read the model status.' };
  } finally {
    clearTimeout(timer);
  }
}

function isKokoroModelHealth(health) {
  if (!health || typeof health !== 'object') return false;
  // Server probes from older builds only carried { ok, status } and must not
  // overwrite file readiness ("unreachable" is not "not downloaded").
  return Object.hasOwn(health, 'modelReady')
    || Object.hasOwn(health, 'voiceReady')
    || Object.hasOwn(health, 'hasConsent');
}

function applyKokoroHealth(health) {
  data.health = { ...data.health, kokoro: health };
  updateKokoroProgress();
  updateKokoroCard();
}

function updateKokoroProgress() {
  const status = data.health?.kokoro || {};
  const panel = document.getElementById('dictationKokoroProgress');
  if (!panel) return;
  const isDownloading = status.status === 'downloading';
  const isWorking = isDownloading || status.status === 'loading';
  panel.hidden = !isWorking;
  const bar = document.getElementById('dictationKokoroBar');
  const text = document.getElementById('dictationKokoroText');
  const percentBadge = document.getElementById('dictationKokoroPercent');
  if (bar) {
    const pct = status.progress?.percent;
    bar.style.width = Number.isFinite(pct) ? `${pct}%` : '';
    bar.classList.toggle('indeterminate', !Number.isFinite(pct));
  }
  if (text) {
    text.textContent = isDownloading && status.progress?.totalBytes
      ? `Downloading Kokoro model (${formatBytes(status.progress.downloadedBytes)} of ${formatBytes(status.progress.totalBytes)})`
      : status.error || status.message || 'Downloading Kokoro-82M model (~86 MB)…';
  }
  if (percentBadge) {
    const pct = status.progress?.percent;
    percentBadge.textContent = Number.isFinite(pct) ? `${pct}%` : 'Working';
  }
}

function updateWhisperProgress() {
  const selectedEngine = $('#asrEngine')?.value || savedAsrEngine();
  const state = selectedEngine === 'whisper'
    ? whisperProgressState(data.health?.whisper)
    : { visible: false, status: 'hidden', percent: null, text: '', stalled: false, cancellable: false };
  const targets = [
    ['whisperProgressRow', 'whisperProgressText', 'whisperProgressBar', 'whisperProgressPercent'],
    ['dictationWhisperProgress', 'dictationWhisperText', 'dictationWhisperBar', 'dictationWhisperPercent']
  ];
  for (const [rowId, textId, barId, percentId] of targets) {
    const row = document.getElementById(rowId);
    if (!row) continue;
    row.hidden = !state.visible;
    const text = document.getElementById(textId);
    const bar = document.getElementById(barId);
    const percent = document.getElementById(percentId);
    const cancel = row.querySelector('[data-action="whisper-cancel"]');
    const retry = row.querySelector('[data-action="whisper-retry"]');
    if (cancel) cancel.hidden = !state.visible || !state.cancellable;
    if (retry) retry.hidden = !state.visible || !state.stalled;
    if (!state.visible) continue;
    if (text) text.textContent = state.text;
    if (bar) {
      bar.classList.toggle('indeterminate', state.percent == null && !state.stalled);
      bar.style.width = state.percent == null ? '' : `${state.percent}%`;
    }
    if (percent) {
      percent.textContent = state.stalled ? 'Stalled' : state.percent == null ? 'Working' : `${state.percent}%`;
      percent.className = `badge ${state.stalled ? 'bad' : 'info'}`;
    }
  }
}

function whisperInfoFor(model) {
  const id = String(model || '');
  return whisperCatalog().find((item) => item.id === id)
    || WHISPER_MODELS.find((item) => item.id === id)
    || { id, label: id || 'Whisper', sizeBytes: 0, downloaded: null, active: false, status: 'Unknown' };
}

function whisperModelLabel(model) {
  return whisperInfoFor(model).label || model || 'Whisper';
}

function whisperOptionText(item, activeModel = '') {
  const active = item.active || (activeModel && activeModel === item.id);
  const status = active ? 'Active' : item.downloaded === true ? 'Installed' : item.downloaded === false ? 'Not installed' : 'Status unknown';
  return `${item.label} · ${formatBytes(item.sizeBytes)} · ${status}`;
}

function whisperModelOptions(selected) {
  const models = whisperCatalog();
  if (selected && !models.some((item) => item.id === selected)) {
    models.push({ ...whisperInfoFor(selected), id: selected });
  }
  const activeModel = data.health?.whisper?.activeModel || '';
  return models.map((item) => `<option value="${esc(item.id)}" ${selected === item.id ? 'selected' : ''}>${esc(whisperOptionText(item, activeModel))}</option>`).join('');
}

function whisperModelCard() {
  const selected = settings.whisperModel || 'small';
  const info = whisperInfoFor(selected);
  return `<div class="whisper-model-card" id="whisperModelCard">
    <div class="row-side" style="justify-content:space-between;align-items:flex-start">
      <div class="row-main"><b id="whisperSelectedName">${esc(info.label)}</b><small class="card-note" id="whisperSelectedMeta">${esc(info.status || 'Status unknown')}</small></div>
      <span class="badge info" id="whisperStatusBadge">${esc(info.status || 'Status unknown')}</span>
    </div>
    <div class="whisper-facts"><span>Download <b id="whisperSize">${esc(formatBytes(info.sizeBytes))}</b></span><span>Active model <b id="whisperActiveModel">None</b></span></div>
    <div class="row-side" style="justify-content:space-between;margin-top:10px"><span class="card-note" id="whisperActionNote"></span><button class="button primary" id="whisperAction" type="button" data-action="whisper-switch" data-model="${esc(selected)}">Download</button></div>
  </div>`;
}

function updateWhisperModelControls() {
  const select = $('#whisper');
  const selected = select?.value || settings.whisperModel || 'small';
  const info = whisperInfoFor(selected);
  const health = data.health?.whisper || {};
  const activeModel = health.activeModel || health.active_model || '';
  const downloaded = info.downloaded;
  const isActive = Boolean(activeModel ? activeModel === selected : info.active);
  const switching = Boolean(health.switching) || ['downloading', 'loading'].includes(health.status);
  const stalled = Boolean(health.progress?.stalled);
  const targetModel = health.targetModel || health.target_model || '';
  const targetMatches = !targetModel || targetModel === selected;
  const switchError = targetMatches ? health.switchError || health.switch_error || '' : '';
  const failedForSelection = targetMatches && health.status === 'error';
  const statusText = isActive ? 'Active' : downloaded === true ? 'Installed' : downloaded === false ? 'Not installed' : 'Status unknown';
  const badgeKind = isActive || downloaded === true ? 'good' : 'info';
  const name = $('#whisperSelectedName');
  const meta = $('#whisperSelectedMeta');
  const badge = $('#whisperStatusBadge');
  const size = $('#whisperSize');
  const active = $('#whisperActiveModel');
  const action = $('#whisperAction');
  const actionNote = $('#whisperActionNote');
  const preset = $('#performancePreset');
  const presetNote = $('#performancePresetNote');
  if (name) name.textContent = info.label;
  if (meta) meta.textContent = statusText;
  if (badge) {
    badge.textContent = statusText;
    badge.className = `badge ${badgeKind}`;
  }
  if (size) size.textContent = formatBytes(info.sizeBytes);
  if (active) active.textContent = activeModel ? whisperModelLabel(activeModel) : 'None';
  if (preset) {
    preset.disabled = switching;
    if (document.activeElement !== preset) preset.value = settings.performancePreset || 'custom';
  }
  if (presetNote) {
    const presetValue = preset?.value || settings.performancePreset || 'custom';
    presetNote.textContent = WHISPER_PRESETS[presetValue]?.description || WHISPER_PRESETS.custom.description;
  }
  if (select) {
    select.disabled = switching;
    for (const option of select.options) {
      option.textContent = whisperOptionText(whisperInfoFor(option.value), activeModel);
    }
    if (!switching) select.value = selected;
  }
  if (action) {
    const activeWork = switching && !stalled;
    action.disabled = isActive || activeWork;
    action.dataset.model = selected;
    action.textContent = isActive ? 'Active' : activeWork ? 'Switching…' : stalled || failedForSelection || switchError ? 'Retry' : downloaded === true ? 'Switch' : 'Download';
  }
  if (actionNote) {
    const noteError = isActive ? '' : switchError;
    actionNote.textContent = stalled
      ? 'Download stalled. Retry or cancel.'
      : switching
        ? health.message || `Preparing ${whisperModelLabel(targetModel || selected)}.`
        : failedForSelection
          ? health.message || 'The Whisper model failed to load.'
          : noteError
            ? `Switch failed: ${noteError}`
            : downloaded === false
              ? activeModel
                ? 'Not installed yet. Choose Download; the current model keeps working until the switch completes.'
                : 'Not installed yet. Choose Download to fetch it.'
              : downloaded == null
                ? 'Model status is unavailable. Check again.'
                : isActive ? 'This model is ready for dictation.' : 'Ready to load for dictation.';
  }
}

function localOllamaModel() {
  return settings.providers?.local?.model || 'qwen3:8b';
}

function asrEngineCard() {
  const engine = asrEngineInfo(savedAsrEngine());
  return `<div class="whisper-model-card" id="asrModelCard" ${savedAsrEngine() === 'whisper' ? 'hidden' : ''}>
    <div class="row-side" style="justify-content:space-between;align-items:flex-start">
      <div class="row-main"><b id="asrSelectedName">${esc(engine.label)}</b><small class="card-note" id="asrSelectedMeta">Optional engine. Check status or load it when you are ready.</small></div>
      <span class="badge info" id="asrStatusBadge">Not checked</span>
    </div>
    <div class="whisper-facts">
      <span>Runtime <b id="asrBackend">${esc(engine.backend || 'Optional Python service')}</b></span>
      <span>Artifacts <b id="asrSize">${esc(formatBytes(engine.sizeBytes))}</b></span>
      <span>Device <b id="asrDeviceFact">Not loaded</b></span>
    </div>
    <div class="row-side" style="justify-content:space-between;margin-top:10px;flex-wrap:wrap">
      <span class="card-note" id="asrActionNote">Nothing is downloaded or loaded until you choose an action.</span>
      <span class="row-side" style="gap:8px">
        <button class="button" id="asrCheck" type="button" data-action="asr-check">Check status</button>
        <button class="button" id="asrDownload" type="button" data-action="asr-download">Download model</button>
        <button class="button primary" id="asrLoad" type="button" data-action="asr-load">Load model</button>
        <button class="button" id="asrCancel" type="button" data-action="asr-cancel" hidden>Cancel</button>
        <button class="button" id="asrUnload" type="button" data-action="asr-unload" hidden>Unload</button>
      </span>
    </div>
    <div class="whisper-download" id="asrProgress" hidden>
      <div class="row-side" style="justify-content:space-between"><b id="asrProgressTitle">Speech model</b><span class="badge info" id="asrProgressPercent">Working</span></div>
      <div class="progress-track"><i id="asrProgressBar"></i></div>
      <small class="card-note" id="asrProgressText"></small>
    </div>
    <p class="card-note">The optional runtime stays local and runs in a separate process. It is never bundled with Whisper and is never started just by saving settings.</p>
  </div>`;
}

function updateAsrControls() {
  const select = $('#asrEngine');
  const selected = select?.value || savedAsrEngine();
  const engine = asrEngineInfo(selected);
  const saved = savedAsrEngine();
  const isWhisper = selected === 'whisper';
  const unsaved = selected !== saved;
  for (const field of $$('.asr-optional-field')) field.hidden = isWhisper;
  for (const field of $$('.whisper-only-field')) field.hidden = !isWhisper;
  const note = $('#asrEngineNote');
  if (note) note.textContent = engine.deviceHint || '';
  const languageNote = $('#asrLanguageNote');
  const languageInput = $('#asrLanguage');
  const supportsLanguage = engine.languageHint === true;
  if (languageNote) {
    languageNote.textContent = supportsLanguage
      ? 'Use an ISO code such as en. Leave blank to auto-detect.'
      : `${engine.label} detects the language internally and ignores this hint. Choose Whisper or Qwen3-ASR to force English.`;
    languageNote.className = supportsLanguage ? 'card-note' : 'card-note fallback-warning';
  }
  if (languageInput) {
    languageInput.setAttribute('aria-invalid', supportsLanguage ? 'false' : 'true');
    languageInput.title = supportsLanguage ? '' : `${engine.label} ignores the speech language hint.`;
  }
  const card = $('#asrModelCard');
  if (card) card.hidden = isWhisper;
  const whisperCard = $('#whisperModelCard');
  if (whisperCard) whisperCard.hidden = !isWhisper;
  if (isWhisper || !card) return;

  const health = unsaved
    ? { status: 'stopped', message: 'Save dictation settings to apply the selected engine.', busy: false, downloaded: null }
    : (data.health?.asr || {});
  const status = String(health.status || 'stopped');
  const busy = Boolean(health.busy);
  const ready = status === 'ready';
  const badgeInfo = unsaved ? { text: 'Unsaved', kind: 'info' } : asrBadge(health);
  const name = $('#asrSelectedName');
  const meta = $('#asrSelectedMeta');
  const badge = $('#asrStatusBadge');
  const backend = $('#asrBackend');
  const size = $('#asrSize');
  const device = $('#asrDeviceFact');
  if (name) name.textContent = engine.label;
  if (meta) meta.textContent = unsaved ? 'Save dictation settings to apply this engine.' : health.message || 'Status not checked.';
  if (badge) {
    badge.textContent = badgeInfo.text;
    badge.className = `badge ${badgeInfo.kind}`;
    badge.title = health.message || '';
  }
  if (backend) backend.textContent = health.backend || engine.backend || 'Optional Python service';
  if (size) size.textContent = formatBytes(health.approxSizeBytes || engine.sizeBytes);
  if (device) device.textContent = ready
    ? [health.device, health.computeType].filter(Boolean).join(' · ') || 'Ready'
    : health.status === 'error' ? 'Unavailable' : 'Not loaded';

  const check = $('#asrCheck');
  const download = $('#asrDownload');
  const load = $('#asrLoad');
  const cancel = $('#asrCancel');
  const unload = $('#asrUnload');
  if (check) check.disabled = false;
  if (download) {
    download.hidden = ready || health.downloaded === true;
    download.disabled = unsaved || busy;
  }
  if (load) {
    load.disabled = unsaved || busy || ready || health.available === false;
    load.textContent = status === 'error' || status === 'canceled'
      ? 'Retry load'
      : health.downloaded === false ? 'Download & load' : 'Load model';
  }
  if (cancel) cancel.hidden = !busy;
  if (unload) {
    unload.hidden = !health.activeModel || busy;
    unload.disabled = unsaved || busy;
  }
  const actionNote = $('#asrActionNote');
  if (actionNote) {
    actionNote.textContent = unsaved
      ? 'Save first; actions use the saved speech-engine settings.'
      : health.message || 'Check status to read the model cache. Loading fetches missing files only when you choose it.';
  }

  const progress = $('#asrProgress');
  if (progress) {
    const visible = !unsaved && Boolean(busy || ['preparing', 'downloading', 'loading'].includes(status));
    progress.hidden = !visible;
    if (visible) {
      const title = $('#asrProgressTitle');
      const text = $('#asrProgressText');
      const percent = $('#asrProgressPercent');
      const bar = $('#asrProgressBar');
      const pct = health.progress?.percent;
      if (title) title.textContent = `${engine.label}${status === 'loading' || status === 'preparing' ? ' · loading' : ' · download'}`;
      if (text) text.textContent = health.message || 'Working…';
      if (percent) {
        percent.textContent = status === 'downloading'
          ? Number.isFinite(pct) ? `${pct}%` : 'Working'
          : 'Loading';
        percent.className = `badge ${health.progress?.stalled ? 'bad' : 'info'}`;
      }
      if (bar) {
        bar.style.width = Number.isFinite(pct) ? `${pct}%` : '';
        bar.classList.toggle('indeterminate', status !== 'downloading' || !Number.isFinite(pct));
      }
    }
  }
}

function ollamaSetupState(service = {}) {
  const model = localOllamaModel();
  if (service.ok) {
    return { title: `${model} is ready`, text: 'Ollama is running and the local model is installed.' };
  }
  if (service.modelAvailable === false) {
    return { title: 'Ollama is running', text: `The ${model} model is not installed yet. Pull it once to use local answers.` };
  }
  if (service.installed) {
    return { title: 'Ollama is installed but not running', text: 'The pull button starts Ollama and downloads the selected model automatically.' };
  }
  return { title: 'Ollama is not installed', text: 'Install Ollama for Windows from the download link, then use Pull model to finish setup.' };
}

function ollamaSetupCard() {
  const state = ollamaSetupState(data.health?.ollama || {});
  const model = localOllamaModel();
  return `<article class="card" id="ollamaSetup">
    <h2 class="card-title">Local model · Ollama</h2>
    <div class="setup-step">
      <span class="row-icon">${icon('M4 5h16v14H4zM8 9h8M8 13h5')}</span>
      <div class="row-main"><b id="ollamaTitle">${esc(state.title)}</b><small id="ollamaText">${esc(state.text)}</small></div>
      <div class="row-side"><button class="button" data-action="ollama-download">Download Ollama</button><button class="button primary" id="ollamaPullButton" data-action="ollama-pull">Pull ${esc(model)}</button><button class="button" data-action="health">Check again</button></div>
    </div>
    <div class="whisper-download" id="ollamaPullProgress" hidden>
      <div class="row-side" style="justify-content:space-between"><b id="ollamaPullStatus">Starting Ollama…</b><span class="badge info" id="ollamaPullPercent">Working</span></div>
      <div class="progress-track"><i id="ollamaPullBar"></i></div>
    </div>
    <p class="card-note">The model is downloaded once into Ollama's local storage. It stays on this computer.</p>
  </article>`;
}

function updateOllamaSetup() {
  const title = document.getElementById('ollamaTitle');
  if (!title) return;
  const state = ollamaSetupState(data.health?.ollama || {});
  title.textContent = state.title;
  const text = document.getElementById('ollamaText');
  if (text) text.textContent = state.text;
  const button = document.getElementById('ollamaPullButton');
  if (button) button.textContent = `Pull ${localOllamaModel()}`;
}

function ollamaProgressLabel(status) {
  const text = String(status || 'Working').replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function updateOllamaProgress(progress = {}) {
  const panel = document.getElementById('ollamaPullProgress');
  if (!panel) return;
  panel.hidden = false;
  const raw = Number(progress.percent);
  const percent = Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : null;
  const bar = document.getElementById('ollamaPullBar');
  if (bar) {
    bar.classList.toggle('indeterminate', percent == null);
    bar.style.width = percent == null ? '' : `${percent}%`;
  }
  const label = document.getElementById('ollamaPullStatus');
  if (label) label.textContent = progress.message || ollamaProgressLabel(progress.status);
  const badge = document.getElementById('ollamaPullPercent');
  if (badge) badge.textContent = percent == null ? 'Working' : `${percent}%`;
}

function toggle(id, checked, label, setting = '', tool = '', permission = '') {
  return `<label class="toggle" aria-label="${esc(label)}"><input id="${esc(id)}" type="checkbox" ${checked ? 'checked' : ''} data-setting="${esc(setting)}" data-tool="${esc(tool)}"${permission ? ` data-permission="${esc(permission)}"` : ''}><span></span></label>`;
}

function updaterStatusText(status) {
  switch (status?.state) {
    case 'disabled-dev': return 'Updates are available in installed builds.';
    case 'checking': return 'Checking for updates…';
    case 'available': return status.version ? `Version ${status.version} is available.` : 'An update is available.';
    case 'not-available': return 'Voxa is up to date.';
    case 'downloading': return status.percent == null ? 'Downloading update…' : `Downloading update… ${status.percent}%`;
    case 'downloaded': return status.version ? `Version ${status.version} is ready. It will install when Voxa quits.` : 'The update is ready. It will install when Voxa quits.';
    case 'error': return 'Could not check for updates. Voxa will try again later.';
    default: return 'Not checked yet.';
  }
}

function updateUpdaterUi(status = updaterStatus) {
  updaterStatus = status || updaterStatus;
  const state = updaterStatus.state || 'idle';
  const version = $('#updateCurrentVersion');
  const currentVersion = updaterStatus.currentVersion || data.appVersion || '';
  if (version) version.textContent = currentVersion ? `Version ${currentVersion}` : 'Development build';
  const text = $('#updateStatusText');
  if (text) text.textContent = updaterStatus.message || updaterStatusText(updaterStatus);
  const check = $('#updateCheck');
  if (check) check.disabled = state === 'disabled-dev' || state === 'checking' || state === 'downloading';
  const download = $('#updateDownload');
  if (download) {
    download.hidden = state !== 'available';
    download.disabled = false;
  }
  const progress = $('#updateProgress');
  if (progress) progress.hidden = state !== 'downloading';
  const rawPercent = updaterStatus.percent == null ? NaN : Number(updaterStatus.percent);
  const percent = Number.isFinite(rawPercent) ? Math.max(0, Math.min(100, Math.round(rawPercent))) : null;
  const bar = $('#updateProgressBar');
  if (bar) {
    bar.classList.toggle('indeterminate', percent == null);
    bar.style.width = percent == null ? '' : `${percent}%`;
  }
  const progressText = $('#updateProgressText');
  if (progressText) progressText.textContent = percent == null ? 'Downloading…' : `${percent}%`;
  const install = $('#updateInstall');
  if (install) {
    install.hidden = state !== 'downloaded';
    install.disabled = false;
  }
  const notes = $('#updateReleaseNotes');
  if (notes) {
    const releaseNotes = String(updaterStatus.releaseNotes || '');
    notes.textContent = releaseNotes;
    notes.hidden = !releaseNotes;
  }
}

function keycap(key) {
  const label = ({ Ctrl: 'Control', Alt: 'Alt', Shift: 'Shift', Win: 'Windows' })[key] || key;
  return `<span class="keycap">${esc(label)}</span>`;
}

function heading(title, subtitle, avatar = false, actions = '') {
  const initial = esc((settings.displayName || data.userName || 'V')[0].toUpperCase());
  return `<header class="page-heading"><div class="greeting${title ? '' : ' no-title'}">${avatar ? `<span class="avatar">${initial}</span>` : ''}<div class="heading-copy">${title ? `<h1>${esc(title)}</h1>` : ''}<p>${esc(subtitle)}</p></div></div>${actions ? `<div class="heading-actions">${actions}</div>` : ''}</header>`;
}

function modeCard(mode, title, copy, hotkey, enabled) {
  return `<article class="card mode-card" data-edit-hotkey="${mode}" tabindex="0">
    <div class="mode-top">
      <span class="mode-icon">${icon(mode === 'dictation' ? 'M9 3h6v12H9zM5 11a7 7 0 0 0 14 0M12 18v3' : 'M12 3v3m0 12v3M4 8h4m8 0h4M4 16h4m8 0h4')}</span>
      <div class="mode-title"><h3>${esc(title)}</h3><p>${esc(copy)}</p></div>
      <span class="mode-status"><i class="status-dot ${enabled ? '' : 'off'}"></i>${enabled ? 'Ready' : 'Off'}</span>
    </div>
    <div class="mode-hotkey">Hold ${String(hotkey).split('+').map(keycap).join(' + ')} in any text field</div>
    <div class="mode-bottom"><span>Click to edit shortcut</span>${toggle(`mode-${mode}Enabled`, enabled, `${title} enabled`, `${mode}Enabled`)}</div>
  </article>`;
}

function notchPreviewStates() {
  return [
    ['idle', 'Idle', ''],
    ['listening', 'Listening', 'Listening · release to ask'],
    ['thinking', 'Thinking', 'Thinking…'],
    ['executing', 'Working', 'Opening Notepad…'],
    ['driving', 'Driving', 'Typing into Notepad…'],
    ['verifying', 'Verifying', 'Checking the result…'],
    ['answer', 'Answer', 'Here is a sample answer from Voxa.'],
    ['chat', 'Chat', ''],
    ['approval', 'Approval', 'Allow this sample action? Nothing will run.'],
    ['error', 'Error', 'A sample microphone or service error.'],
    ['done', 'Done', 'Done.'],
    ['media', 'Media', 'Sample now-playing pill — real transport controls, sample metadata.'],
    ['feed', 'Feed', 'Sample Voxa event alerts with dismiss controls.']
  ];
}

function gallery() {
  if (!data.gallery) return '';
  const samples = [
    ['idle', 'Idle', ''],
    ['listening', 'Listening', 'Listening — release to ask'],
    ['thinking', 'Thinking', 'Thinking.'],
    ['executing', 'Executing', 'Opening Notepad.'],
    ['driving', 'Driving', 'Typing into Notepad.'],
    ['verifying', 'Verifying', 'Checking the result.'],
    ['answer', 'Answer', 'Here is a sample answer from Voxa. The island grows to fit the card, and the height follows the text as it streams in.'],
    ['chat', 'Chat', ''],
    ['approval', 'Approval', 'Allow this sample action? Nothing will run.'],
    ['error', 'Error', 'A sample microphone or service error.'],
    ['done', 'Done', 'Done.'],
    ['media', 'Media', 'Sample now-playing pill - real transport controls, sample metadata.'],
    ['feed', 'Feed', 'Sample Voxa event alerts with dismiss controls.']
  ];
  const style = settings.overlayStyle === 'notch' ? 'notch' : 'island';
  return `<div class="card gallery-control">
    <div class="gallery-row"><span class="gallery-label">States</span>${samples.map(([status, label, detail]) => `<button class="button" data-preview-status="${status}" data-preview-detail="${esc(detail)}">${label}</button>`).join('')}</div>
    <div class="gallery-row"><span class="gallery-label">Sequence</span><button class="button primary" data-action="play-sequence">${gallerySequenceRunning ? 'Restart sequence' : 'Play full sequence'}</button><button class="button" data-gallery-slow aria-pressed="${gallerySlowMotion}">Slow motion · 0.25x</button><button class="button" data-gallery-loop aria-pressed="${galleryLoop}">Loop</button></div>
    <div class="gallery-row"><span class="gallery-label">Style</span><button class="button ${style === 'island' ? 'is-active' : ''}" data-gallery-style="island" aria-pressed="${style === 'island'}">Island</button><button class="button ${style === 'notch' ? 'is-active' : ''}" data-gallery-style="notch" aria-pressed="${style === 'notch'}">Notch</button></div>
    <p class="gallery-hint">The sequence plays appear, listening, thinking, streamed answer, chat, approval, media, feed, done and disappear. Slow motion also slows the island springs.</p>
  </div>`;
}

function galleryDelay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function playGallerySequence() {
  const token = ++gallerySequenceToken;
  gallerySequenceRunning = true;
  if (activePage === 'dashboard') refreshPage('dashboard');
  const steps = [
    ['listening', 'Listening · release to ask', 900],
    ['thinking', 'Thinking…', 900],
    ['executing', 'Opening Notepad…', 900],
    ['driving', 'Typing into Notepad…', 900],
    ['answer', 'Here is a sample answer from Voxa. Words fade in as the island settles into its expanded card, and the height follows the content without a jump.', 2200],
    ['chat', '', 2000],
    ['approval', 'Allow this sample action? Nothing will run in the gallery.', 1500],
    ['media', '', 1600],
    ['feed', '', 1800],
    ['done', 'Done.', 900],
    ['idle', '', 850]
  ];
  try {
    await api.setOverlayOptions({ slowMotion: gallerySlowMotion });
    do {
      for (const [status, message, ms] of steps) {
        if (token !== gallerySequenceToken) return;
        await api.previewOverlay(status, message);
        await galleryDelay(ms * (gallerySlowMotion ? 4 : 1));
      }
    } while (galleryLoop && token === gallerySequenceToken); // eslint-disable-line no-unmodified-loop-condition -- both flags are cleared by the stop control between awaits
  } catch (error) {
    note(error.message || 'The gallery sequence stopped.');
  } finally {
    if (token === gallerySequenceToken) {
      gallerySequenceRunning = false;
      if (activePage === 'dashboard') refreshPage('dashboard');
    }
  }
}

function dashboard() {
  const health = data.health || {};
  const provider = settings.chatProvider || 'local';
  const config = settings.providers?.[provider] || {};
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const name = settings.displayName || data.userName || 'there';
  const turns = data.turns || [];
  const recentTurns = [...turns].slice(-4).reverse();
  const tips = [
    ['Dictation', 'Hold your dictation shortcut, speak, and release to type.'],
    ['Agent', 'Ask for help, then approve any desktop action in the notch.'],
    ['Memory', 'Say "remember that." to save a short note for later.'],
    ['Privacy', 'Transcripts and history stay in your local Voxa data folder.']
  ];
  const styleLabel = settings.overlayStyle === 'notch' ? 'Notch' : 'Island';
  const dictationOn = settings.dictationEnabled !== false;
  const agentOn = settings.agentEnabled !== false;
  const historyOn = settings.historyEnabled !== false;
  const hotkeyCaps = (hotkey) => String(hotkey || '').split('+').filter(Boolean).map((key) => `<span class="keycap">${esc(key)}</span>`).join('');
  const modelLabel = config.model || 'No model selected';
  return `${heading(`${greeting}, ${name}.`, 'Your voice workspace is ready when you are.', false, `
    <button class="button primary" data-page-link="agent">Set up Agent</button>
    <button class="button" data-page-link="dictation">Set up dictation</button>
    <button class="button ghost" data-action="health">Check services</button>`)}
  <section class="status-deck" aria-label="Status summary">
    <div class="status-deck-head">
      <span class="status-deck-title"><span class="palette-dot"></span>Voice workspace</span>
      <div class="hero-chips">
        ${healthChip('healthOllama', serviceStatus(health.ollama, 'Ollama'))}
        ${healthChip('healthWhisper', speechChipStatus())}
        <span class="chip"><b>${esc(providerLabel(provider))}</b>${esc(modelLabel)}</span>
      </div>
      <span class="palette-hint"><span class="keycap">${esc(styleLabel)}</span></span>
    </div>
    <div class="palette-rows status-grid">
      <div class="palette-row is-active">
        <span class="palette-tile">${icon('M9 3h6v10H9zM6 11a6 6 0 0 0 12 0M12 17v3')}</span>
        <div class="summary-cell"><b>Dictation</b><small>${dictationOn ? 'Ready to type on release' : 'Turned off'}</small></div>
        <span class="palette-hint">${hotkeyCaps(settings.dictationHotkey || 'Ctrl+Q')}</span>
      </div>
      <div class="palette-row">
        <span class="palette-tile">${icon('M12 3v3m0 12v3M4 8h4m8 0h4M4 16h4m8 0h4M9 12a3 3 0 1 1 6 0 3 3 0 0 1-6 0')}</span>
        <div class="summary-cell"><b>Agent</b><small>${agentOn ? 'Ready for approved actions' : 'Turned off'}</small></div>
        <span class="palette-hint">${hotkeyCaps(settings.agentHotkey || 'Alt+Q')}</span>
      </div>
      <div class="palette-row">
        <span class="palette-tile">${icon('M4 5h16v15H4zM8 3v4m8-4v4M4 10h16')}</span>
        <div class="summary-cell"><b>History</b><small>${historyOn ? 'Saving turns on this device' : 'Paused'}</small></div>
        <span class="badge ${historyOn ? 'good' : ''}">${historyOn ? 'On' : 'Off'}</span>
      </div>
      <div class="palette-row">
        <span class="palette-tile">${icon('M4 20V5m0 15h16M8 16l4-5 3 2 5-7')}</span>
        <div class="summary-cell"><b>Saved turns</b><small>${turns.length ? 'Recent activity on Insights' : 'No turns saved yet'}</small></div>
        <span class="badge info">${turns.length}</span>
      </div>
    </div>
    <div class="palette-foot"><span class="palette-dot"></span><small>Local-first · nothing leaves this device</small><span class="palette-foot-note">Hold a shortcut, speak, and Voxa types it in.</span></div>
  </section>
  <div class="section-head"><h2>Voice modes</h2><p>Two ways to wake Voxa up.</p></div>
  <div class="mode-grid">
    ${modeCard('dictation', 'Dictation Mode', 'Speak and type into the focused field.', settings.dictationHotkey || 'Ctrl+Q', settings.dictationEnabled !== false)}
    ${modeCard('agent', 'Agent Mode', 'Ask for help and approve desktop actions.', settings.agentHotkey || 'Alt+Q', settings.agentEnabled !== false)}
  </div>
  <div class="section-head"><h2>Quick actions</h2><p>Shortcuts to the setups you use.</p></div>
  <div class="card rows-card">
    <div class="row"><span class="row-icon">${icon('M4 5h16v14H4zM8 9h8M8 13h5')}</span><div class="row-main"><b>Switch conversation model</b><small>Provider and fallback live in Agent.</small></div><div class="row-side"><button class="button" data-page-link="agent">Open</button></div></div>
    <div class="row"><span class="row-icon">${icon('M4 5h16v14H4zM8 9h8M8 13h5')}</span><div class="row-main"><b>Speech model</b><small>Whisper model size, download, compute.</small></div><div class="row-side"><button class="button" data-page-link="dictation">Open</button></div></div>
    ${whisperProgressRow()}
    <div class="row"><span class="row-icon">${icon('M9 3h6v12H9zM5 11a7 7 0 0 0 14 0')}</span><div class="row-main"><b>Voice replies</b><small>Read agent answers aloud</small></div><div class="row-side">${toggle('spokenReplies', settings.spokenReplies !== false, 'Voice replies', 'spokenReplies')}</div></div>
  </div>
  <div class="section-head"><h2>Recent turns</h2><button class="button" data-page-link="insights">Open Insights</button></div>
  <div class="card rows-card">${recentTurns.length ? recentTurns.map((turn) => `<div class="row"><span class="row-icon">${icon('M12 7v5l3 2m9-2A9 9 0 1 1 3 12a9 9 0 0 1 18 0Z')}</span><div class="row-main"><b>${esc(turn.said)}</b><small>${esc(turn.did)}</small></div><small>${new Date(turn.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small></div>`).join('') : '<div class="empty">No saved turns yet. Dictate or ask with the island and they will appear here.</div>'}</div>
  <div class="section-head"><h2>Privacy</h2><p>Decide what Voxa keeps on this device.</p></div>
  <div class="card rows-card privacy-card">
    <div class="row"><span class="row-icon">${icon('M12 3l7 3v6c0 4.4-3 7.6-7 9-4-1.4-7-4.6-7-9V6l7-3z')}</span><div class="row-main"><b>Save turn history</b><small class="card-note">When off, new dictation, agent, and chat turns stay out of history and logs.</small></div><div class="row-side">${toggle('historyEnabled', settings.historyEnabled !== false, 'Save turn history', 'historyEnabled')}</div></div>
    <div class="row"><span class="row-icon">${icon('M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13')}</span><div class="row-main"><b>Clear all data</b><small class="card-note">Removes saved turns, chat, memory, activity logs, and downloaded voice models from this device.</small></div><div class="row-side"><button class="button danger" data-action="clear-all-data">Clear all data</button></div></div>
  </div>
  ${data.gallery ? `<div class="section-head"><h2>Overlay playground</h2><p>Preview every island state without starting a turn.</p></div>${gallery()}` : ''}
  <div class="section-head tips-head"><div><h2>Tips</h2><p>Small ideas to get started.</p></div><div class="carousel-controls"><button class="icon-button" data-carousel="-1" aria-label="Previous tips">‹</button><button class="icon-button" data-carousel="1" aria-label="Next tips">›</button></div></div>
  <div class="carousel" id="tips">${tips.map(([title, copy], index) => `<article class="tip-card"><span class="badge">${index + 1} / ${tips.length}</span><h3>${esc(title)}</h3><p>${esc(copy)}</p></article>`).join('')}</div>`;
}

function insights() {
  const turns = data.turns || [];
  const bars = Array(7).fill(0);
  turns.forEach((turn) => {
    const days = Math.floor((Date.now() - new Date(turn.time).getTime()) / 86400000);
    if (days >= 0 && days < 7) bars[6 - days] += 1;
  });
  const max = Math.max(1, ...bars);
  const points = bars.map((count, index) => `${35 + index * 125},${170 - (count / max) * 125}`).join(' ');
  return `${heading('Insights', 'How much you have been leaning on Voxa.')}
  <div class="stats"><article class="stat-card"><b>${turns.length}</b><small>Saved turns</small></article><article class="stat-card"><b>${turns.filter((turn) => /dictat/i.test(turn.did)).length}</b><small>Dictation turns</small></article><article class="stat-card"><b>${esc(settings.mode || 'agent')}</b><small>Current mode</small></article></div>
  <div class="section-head"><h2>Last seven days</h2></div>
  <div class="chart-card"><svg viewBox="0 0 850 205" role="img" aria-label="Voice turns by day"><path class="chart-grid" d="M30 178H835M30 110H835M30 42H835"/><polyline class="chart-line" points="${points}"/>${bars.map((count, index) => `<circle class="chart-dot" cx="${35 + index * 125}" cy="${170 - (count / max) * 125}" r="4"/>`).join('')}<text x="35" y="200" class="chart-label">6 days ago</text><text x="770" y="200" class="chart-label">Today</text></svg></div>`;
}

function historyResults() {
  const found = (data.turns || []).filter((turn) => `${turn.said} ${turn.did}`.toLowerCase().includes(historyQuery.toLowerCase()));
  const days = {};
  found.forEach((turn) => {
    const day = new Date(turn.time).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
    (days[day] ||= []).push(turn);
  });
  const content = Object.entries(days).map(([day, items]) => `<div class="section-head"><h2>${esc(day)}</h2>${chip(countLabel(items.length, 'turn'))}</div><div class="card rows-card">${items.map((turn) => `<div class="row"><span class="row-icon">${icon('M12 4v16m-7-8h14')}</span><div class="row-main"><b>${esc(turn.said)}</b><small>${esc(turn.did)}</small></div><small>${new Date(turn.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small></div>`).join('')}</div>`).join('');
  return content || '<div class="empty">No matching turns yet.</div>';
}

function historyPage() {
  return `${heading('History', 'Search a past request and its result.')}
  <div class="page-stack">
    <div class="history-tools"><input id="historySearch" class="input" aria-label="Search history" placeholder="Search history" value="${esc(historyQuery)}"><button class="button danger" data-action="clear-history">Clear history</button></div>
    <div id="historyResults">${historyResults()}</div>
  </div>`;
}

function infoTipIcon() {
  return '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2"/><path d="M8 7.4v3.2"/><circle cx="8" cy="5.1" r=".6" fill="currentColor" stroke="none"/></svg>';
}

/* Static caveats ride on data-tip; dynamic notes render in .info-bubble so
   updateAsrControls/updateWhisperModelControls can keep writing textContent. */
function infoTip(label, tip) {
  return `<button type="button" class="info-tip" aria-label="${esc(label)}" data-tip="${esc(tip)}">${infoTipIcon()}</button>`;
}

function infoTipNote(label, content) {
  return `<button type="button" class="info-tip" aria-label="${esc(label)}"><span class="info-bubble">${content}</span>${infoTipIcon()}</button>`;
}

function dictation() {
  const microphones = settings._microphones || [];
  const selected = settings.microphoneId || '';
  const selectedModel = settings.whisperModel || 'small';
  const preset = Object.hasOwn(WHISPER_PRESETS, settings.performancePreset) ? settings.performancePreset : 'custom';
  const presetInfo = WHISPER_PRESETS[preset];
  const isWhisperSaved = savedAsrEngine() === 'whisper';
  const hiddenForWhisper = isWhisperSaved ? '' : 'hidden';
  const hiddenForOptional = isWhisperSaved ? 'hidden' : '';
  const refreshIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/></svg>';
  return `${heading('Dictation', 'Set up how Voxa listens and types.')}
  <div class="page-stack">
    <article class="card">
      <header class="card-head">
        <h2 class="card-title">Dictation shortcut</h2>
        <p class="card-desc">Hold a key to record, release to type the transcript.</p>
      </header>
      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-main">
            <div class="setting-label-line"><span class="setting-label">Shortcut</span>${infoTip('About the dictation shortcut', 'Ctrl+Space may conflict with Windows input switching.')}</div>
            <span class="setting-desc">Start and stop dictation from anywhere on the desktop.</span>
          </div>
          <div class="setting-control"><button class="button" type="button" data-edit-hotkey="dictation">Edit · ${esc(settings.dictationHotkey || 'Ctrl+Q')}</button></div>
        </div>
        <div class="setting-row">
          <div class="setting-main">
            <span class="setting-label">Enable dictation</span>
            <span class="setting-desc">Listen for the shortcut while Voxa is running.</span>
          </div>
          <div class="setting-control">${toggle('page-dictationEnabled', settings.dictationEnabled !== false, 'Enable dictation', 'dictationEnabled')}</div>
        </div>
      </div>
    </article>

    <article class="card">
      <header class="card-head">
        <h2 class="card-title">Model &amp; Device</h2>
        <p class="card-desc">Pick the speech engine, the model, and where it runs.</p>
      </header>
      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-main">
            <div class="setting-label-line"><span class="setting-label">Speech engine</span>${infoTipNote('About the speech engine', `<small class="card-note" id="asrEngineNote">${esc(asrEngineInfo(savedAsrEngine()).deviceHint || '')}</small>`)}</div>
            <span class="setting-desc">Engine that turns recorded speech into text.</span>
          </div>
          <div class="setting-control">
            <select class="select" id="asrEngine">${asrEngines().map((engine) => `<option value="${esc(engine.id)}" ${savedAsrEngine() === engine.id ? 'selected' : ''}>${esc(engine.label)}</option>`).join('')}</select>
          </div>
        </div>
        <div class="setting-row whisper-only-field" ${hiddenForWhisper}>
          <div class="setting-main">
            <span class="setting-label">Whisper model</span>
            <span class="setting-desc">Model file loaded by the bundled Whisper engine.</span>
          </div>
          <div class="setting-control"><select class="select" id="whisper">${whisperModelOptions(selectedModel)}</select></div>
        </div>
        <div class="setting-row whisper-only-field" ${hiddenForWhisper}>
          <div class="setting-main">
            <div class="setting-label-line"><span class="setting-label">Performance preset</span>${infoTipNote('About the performance preset', `<small class="card-note" id="performancePresetNote">${esc(presetInfo.description)}</small>`)}</div>
            <span class="setting-desc">Trade-off between speed, accuracy, and download size.</span>
          </div>
          <div class="setting-control">
            <select class="select" id="performancePreset">${Object.entries(WHISPER_PRESETS).map(([id, item]) => `<option value="${esc(id)}" ${preset === id ? 'selected' : ''}>${esc(item.label)}${item.model ? ` · ${esc(item.model)}` : ''}</option>`).join('')}</select>
          </div>
        </div>
        <div class="setting-row whisper-only-field" ${hiddenForWhisper}>
          <div class="setting-main">
            <span class="setting-label">Compute</span>
            <span class="setting-desc">Run Whisper on the CPU or an NVIDIA GPU.</span>
          </div>
          <div class="setting-control">
            <select class="select" id="device"><option value="cpu" ${settings.whisperDevice !== 'cuda' ? 'selected' : ''}>CPU · int8</option><option value="cuda" ${settings.whisperDevice === 'cuda' ? 'selected' : ''}>NVIDIA GPU · float16</option></select>
          </div>
        </div>
        <div class="setting-row asr-optional-field" ${hiddenForOptional}>
          <div class="setting-main">
            <div class="setting-label-line"><span class="setting-label">Device</span>${infoTip('About the device setting', 'CUDA is explicit: if you choose it, an unavailable GPU is an error, not a silent switch.')}</div>
            <span class="setting-desc">Hardware used to run the optional speech engine.</span>
          </div>
          <div class="setting-control">
            <select class="select" id="asrDevice">${['auto', 'cpu', 'cuda'].map((value) => `<option value="${value}" ${settings.asrDevice === value ? 'selected' : ''}>${value === 'auto' ? 'Auto · GPU when compatible' : value.toUpperCase()}</option>`).join('')}</select>
          </div>
        </div>
        <div class="setting-row asr-optional-field" ${hiddenForOptional}>
          <div class="setting-main">
            <span class="setting-label">Compute</span>
            <span class="setting-desc">Numeric precision for the optional speech engine.</span>
          </div>
          <div class="setting-control">
            <select class="select" id="asrComputeType">${['auto', 'float32', 'float16', 'bfloat16'].map((value) => `<option value="${value}" ${settings.asrComputeType === value ? 'selected' : ''}>${value === 'auto' ? 'Auto' : value}</option>`).join('')}</select>
          </div>
        </div>
      </div>
    </article>

    <article class="card">
      <header class="card-head">
        <h2 class="card-title">Transcription</h2>
        <p class="card-desc">Send audio locally or to a cloud service, and shape the request.</p>
      </header>
      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-main">
            <span class="setting-label">Transcription</span>
            <span class="setting-desc">Run recognition on this PC or through a cloud API.</span>
          </div>
          <div class="setting-control">
            <select class="select" id="sttProvider"><option value="local" ${settings.sttProvider !== 'cloud' ? 'selected' : ''}>Local</option><option value="cloud" ${settings.sttProvider === 'cloud' ? 'selected' : ''}>Cloud API</option></select>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-main">
            <span class="setting-label">Cloud service</span>
            <span class="setting-desc">Provider used when transcription runs in the cloud.</span>
          </div>
          <div class="setting-control">
            <select class="select" id="sttCloudProvider">${['openai', 'groq'].map((provider) => `<option value="${provider}" ${settings.sttCloudProvider === provider ? 'selected' : ''}>${provider}</option>`).join('')}</select>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-main">
            <span class="setting-label">Cloud model</span>
            <span class="setting-desc">Model name sent to the cloud provider.</span>
          </div>
          <div class="setting-control">
            <input class="input" id="sttModel" value="${esc(settings.sttModel || 'whisper-1')}">
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-main">
            <div class="setting-label-line"><span class="setting-label">Speech language</span>${infoTipNote('About the speech language', `<small class="card-note ${asrEngineInfo(settings.asrEngine || 'whisper').languageHint === true ? '' : 'fallback-warning'}" id="asrLanguageNote">Use an ISO code such as en. Leave blank to auto-detect. Whisper and Qwen3-ASR honour this hint.</small>`)}</div>
            <span class="setting-desc">Language hint passed to engines that support one.</span>
          </div>
          <div class="setting-control">
            <input class="input" id="asrLanguage" maxlength="40" placeholder="Auto / model default" value="${esc(settings.asrLanguage || '')}">
          </div>
        </div>
        <div class="setting-row asr-optional-field" ${hiddenForOptional}>
          <div class="setting-main">
            <div class="setting-label-line"><span class="setting-label">Chunk length</span>${infoTip('About chunk length', 'Parakeet and Granite use chunks; Qwen handles long-form audio natively.')}</div>
            <span class="setting-desc">Maximum audio sent per optional-engine request.</span>
          </div>
          <div class="setting-control">
            <div class="stepper">
              <button type="button" class="stepper-btn" data-stepper-step="-1" aria-label="Decrease chunk length">−</button>
              <div class="stepper-field">
                <input class="stepper-input" id="asrChunkSeconds" type="number" min="1" max="120" step="1" value="${esc(settings.asrChunkSeconds ?? 30)}">
                <span class="stepper-unit">s</span>
              </div>
              <button type="button" class="stepper-btn" data-stepper-step="1" aria-label="Increase chunk length">+</button>
            </div>
          </div>
        </div>
        <div class="setting-row asr-optional-field" ${hiddenForOptional}>
          <div class="setting-main">
            <div class="setting-label-line"><span class="setting-label">Request word timestamps</span>${infoTip('About word timestamps', 'Only surfaced when a backend returns native word timing. Tokens are never relabeled as words.')}</div>
            <span class="setting-desc">Include word-level timing when the engine returns it.</span>
          </div>
          <div class="setting-control">${toggle('asrWordTimestamps', settings.asrWordTimestamps === true, 'Request word timestamps', 'asrWordTimestamps')}</div>
        </div>
      </div>
    </article>

    <article class="card">
      <header class="card-head">
        <h2 class="card-title">Voice Activity Detection</h2>
        <p class="card-desc">Skip silent stretches before optional local engines transcribe.</p>
      </header>
      <div class="setting-group">
        <div class="setting-row asr-optional-field" ${hiddenForOptional}>
          <div class="setting-main">
            <div class="setting-label-line"><span class="setting-label">Voice activity detection</span>${infoTip('About voice activity detection', 'Trim silence before local transcription. This does not change microphone capture.')}</div>
            <span class="setting-desc">Drop silence before local transcription.</span>
          </div>
          <div class="setting-control">${toggle('asrVad', settings.asrVad !== false, 'Voice activity detection', 'asrVad')}</div>
        </div>
      </div>
      <p class="card-note whisper-only-field" ${hiddenForWhisper}>Whisper handles silence on its own. Voice activity detection applies to optional local engines such as Parakeet, Qwen3-ASR, and Granite.</p>
    </article>

    <article class="card">
      <header class="card-head">
        <h2 class="card-title">Microphone</h2>
        <p class="card-desc">Pick the input device and check that Voxa hears you.</p>
      </header>
      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-main">
            <span class="setting-label">Microphone</span>
            <span class="setting-desc">Input device used for dictation and microphone tests.</span>
          </div>
          <div class="setting-control">
            <div class="input-action">
              <select class="select" id="mic"><option value="">System default</option>${microphones.map((item) => `<option value="${esc(item.id)}" ${selected === item.id ? 'selected' : ''}>${esc(item.label)}</option>`).join('')}</select>
              <button class="icon-button" id="refreshMic" type="button" aria-label="Refresh microphones" title="Refresh microphones">${refreshIcon}</button>
            </div>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-main">
            <span class="setting-label">Input level</span>
            <span class="setting-desc">Live volume from the selected microphone.</span>
          </div>
          <div class="setting-control">
            <div class="meter-box">
              <div class="input-meter" aria-hidden="true"><i id="settingsMicLevel"></i></div>
              <span class="meter-caption">Speak to test</span>
            </div>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-main">
            <span class="setting-label">Mic test</span>
            <span class="setting-desc">Record a 3-second clip, play it back, then transcribe it.</span>
            <span class="card-note setting-result" id="micTestResult">Records, plays back, then transcribes.</span>
          </div>
          <div class="setting-control">
            <button class="button" id="micTest" type="button" ${micTestRunning ? 'disabled' : ''}>Test microphone</button>
          </div>
        </div>
      </div>
    </article>

    <article class="card">
      <header class="card-head">
        <h2 class="card-title">Voice replies</h2>
        <p class="card-desc">Choose how Voxa reads answers aloud.</p>
      </header>
      <div class="setting-group">
        <div class="setting-block">
          <div class="setting-main">
            <span class="setting-label">Engine</span>
            <span class="setting-desc">Which voice speaks replies. Each works offline once ready.</span>
          </div>
          <div class="tts-engine-cards" role="radiogroup" aria-label="Voice engine">
            <button type="button" class="tts-engine-card" data-tts-engine="windows" role="radio" aria-checked="false">
              <span class="tts-engine-title">Windows (built-in)</span>
              <small>Instant and offline. Robotic, but always available.</small>
            </button>
            <button type="button" class="tts-engine-card" data-tts-engine="kokoro" role="radio" aria-checked="false">
              <span class="tts-engine-title">Kokoro <span class="badge info">Natural</span></span>
              <small>Small local model. Warm, natural voices with a one-time download.</small>
            </button>
            <button type="button" class="tts-engine-card" data-tts-engine="omnivoice" role="radio" aria-checked="false">
              <span class="tts-engine-title">OmniVoice (local) <span class="badge high-end" title="Needs a CUDA GPU for good speed. Best quality, voice cloning, 600+ languages.">High-end</span></span>
              <small>Needs a CUDA GPU for good speed. Best quality, voice cloning, 600+ languages.</small>
            </button>
          </div>
          <select class="select" id="ttsEngine" hidden>
            <option value="windows" ${(settings.ttsEngine || 'windows') === 'windows' ? 'selected' : ''}>Windows (built-in)</option>
            <option value="kokoro" ${settings.ttsEngine === 'kokoro' ? 'selected' : ''}>Kokoro · natural voice</option>
            <option value="omnivoice" ${settings.ttsEngine === 'omnivoice' ? 'selected' : ''}>OmniVoice (local)</option>
          </select>
          <div class="tts-notice" id="ttsNotice" hidden></div>
        </div>
        <div class="setting-row">
          <div class="setting-main">
            <span class="setting-label">Voice</span>
            <span class="setting-desc">Voice used when the Kokoro engine is active.</span>
          </div>
          <div class="setting-control"><select class="select" id="ttsVoice" ${(settings.ttsEngine || 'windows') !== 'kokoro' ? 'disabled' : ''}>${ttsVoiceOptions(settings.ttsVoice || 'af_heart')}</select></div>
        </div>
        <div class="setting-row">
          <div class="setting-main">
            <span class="setting-label">Speed</span>
            <span class="setting-desc">Playback rate for spoken replies.</span>
          </div>
          <div class="setting-control">
            <div class="range-control">
              <input type="range" id="ttsSpeed" min="0.7" max="1.4" step="0.05" value="${settings.ttsSpeed || 1.0}" aria-label="Speech speed">
              <span class="range-val" id="ttsSpeedVal">${(settings.ttsSpeed || 1.0).toFixed(1)}×</span>
            </div>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-main">
            <span class="setting-label">Volume</span>
            <span class="setting-desc">Output level for spoken replies.</span>
          </div>
          <div class="setting-control">
            <div class="range-control">
              <input type="range" id="ttsVolume" min="0" max="1" step="0.05" value="${settings.ttsVolume ?? 1.0}" aria-label="Speech volume">
              <span class="range-val" id="ttsVolumeVal">${Math.round((settings.ttsVolume ?? 1.0) * 100)}%</span>
            </div>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-main">
            <span class="setting-label">Preview</span>
            <span class="setting-desc">Speak a short sample with the current voice settings.</span>
            <span class="card-note setting-result" id="ttsPreviewResult"></span>
          </div>
          <div class="setting-control"><button class="button primary" id="ttsPreview" type="button">Preview voice</button></div>
        </div>
        <div class="setting-row">
          <div class="setting-main">
            <span class="setting-label">Use GPU for Kokoro</span>
            <span class="setting-desc">Load the voice model on CUDA when available; otherwise use the CPU.</span>
          </div>
          <div class="setting-control">${toggle('ttsGpu', settings.ttsGpu === true, 'Use GPU for Kokoro', 'ttsGpu')}</div>
        </div>
        <div class="setting-row">
          <div class="setting-main">
            <span class="setting-label">Automatic voice fallback</span>
            <span class="setting-desc">Use Heart if the selected Kokoro voice is unavailable.</span>
          </div>
          <div class="setting-control">${toggle('ttsAutoVoice', settings.ttsAutoVoice !== false, 'Automatic voice fallback', 'ttsAutoVoice')}</div>
        </div>
        <div class="setting-row">
          <div class="setting-main">
            <span class="setting-label">Battery saver</span>
            <span class="setting-desc">Use the built-in Windows voice while on battery.</span>
          </div>
          <div class="setting-control">${toggle('ttsBatterySaver', settings.ttsBatterySaver !== false, 'Battery saver', 'ttsBatterySaver')}</div>
        </div>
      </div>
      <div class="whisper-model-card" id="kokoroModelCard">
        <div class="row-side" style="justify-content:space-between;align-items:flex-start">
          <div class="row-main"><b id="kokoroSelectedName">Kokoro-82M Model</b><small class="card-note" id="kokoroSelectedMeta">Checking model status…</small></div>
          <span class="badge info" id="kokoroStatusBadge">Checking</span>
        </div>
        <div class="whisper-facts"><span>Download <b>~86 MB</b></span><span>Location <b>AppData/kokoro</b></span></div>
        <div class="row-side" style="justify-content:space-between;margin-top:10px"><span class="card-note" id="kokoroActionNote">One-time download required for natural voice replies.</span><button class="button primary" id="kokoroAction" type="button" data-action="kokoro-download">Download model</button><button class="button" id="kokoroCancel" type="button" data-action="kokoro-cancel" hidden>Cancel</button></div>
      </div>
      ${kokoroProgressPanel()}
      <div class="omni-panel" id="ttsOmniPanel" hidden>
        <div class="row-side" style="justify-content:space-between;align-items:flex-start">
          <div class="row-main"><b>OmniVoice local model</b><small class="card-note" id="omniStatusNote">Reading the local runtime…</small></div>
          <span class="badge info" id="omniStatusBadge">Checking</span>
        </div>
        <div class="form-grid" style="margin-top:12px">
          <label class="field">Voice mode<select class="select" id="ttsOmniMode"><option value="auto" ${settings.ttsOmniMode !== 'design' && settings.ttsOmniMode !== 'clone' ? 'selected' : ''}>Automatic voice</option><option value="design" ${settings.ttsOmniMode === 'design' ? 'selected' : ''}>Design from a description</option><option value="clone" ${settings.ttsOmniMode === 'clone' ? 'selected' : ''}>Clone a reference clip</option></select></label>
          <label class="field">Language<input class="input" id="ttsOmniLanguage" maxlength="40" placeholder="Auto detect" value="${esc(settings.ttsOmniLanguage || '')}"><small class="card-note">Name or ISO code, for example English or en. Leave blank to detect.</small></label>
          <div class="field full" id="ttsOmniInstructWrap" hidden>
            <span>Voice design</span>
            <input type="hidden" id="ttsOmniInstruct" value="${esc(settings.ttsOmniInstruct || '')}">
            <div class="omni-tag-groups">
              ${OMNI_INSTRUCT_GROUPS.map((group) => `<div class="omni-tag-group"><span class="omni-tag-label">${esc(group.label)}</span><div class="omni-tags">${group.tags.map((tag) => `<button type="button" class="omni-tag" data-omni-tag="${esc(tag)}" aria-pressed="false">${esc(tag)}</button>`).join('')}</div></div>`).join('')}
            </div>
            <small class="card-note">OmniVoice accepts these style tags. Pick any combination; leave all unselected for the automatic voice.</small>
            <small class="card-note omni-instruct-preview" id="ttsOmniInstructPreview"></small>
          </div>
          <div class="field full" id="ttsOmniCloneWrap" hidden>
            <label class="field">Reference audio<input class="input" id="ttsOmniRefAudio" maxlength="1024" placeholder="Choose a short WAV or FLAC clip" value="${esc(settings.ttsOmniRefAudio || '')}"></label>
            <div class="row-side"><button class="button" id="ttsOmniBrowse" type="button">Choose audio…</button><button class="button" id="ttsOmniClear" type="button">Clear</button></div>
            <label class="field">Reference transcript · optional<input class="input" id="ttsOmniRefText" maxlength="400" placeholder="What is said in the clip" value="${esc(settings.ttsOmniRefText || '')}"></label>
            <small class="card-note">Add the transcript to skip Whisper and start cloning immediately. Without it, the first clone loads the transcription model once (about 20 seconds).</small>
          </div>
          <label class="field">If OmniVoice fails<select class="select" id="ttsFallbackEngine"><option value="windows" ${settings.ttsFallbackEngine !== 'kokoro' ? 'selected' : ''}>Windows voice</option><option value="kokoro" ${settings.ttsFallbackEngine === 'kokoro' ? 'selected' : ''}>Kokoro</option></select><small class="card-note">The fallback speaks the rest of the reply immediately, and the Windows voice is the last resort.</small></label>
        </div>
        <div class="row-side" style="justify-content:space-between;margin-top:12px"><span class="card-note" id="omniGpuNote">Checking for an NVIDIA GPU…</span><span class="card-note">Location <b>AppData/omnivoice</b></span></div>
        <div class="row-side" style="justify-content:flex-start;margin-top:10px">
          <button class="button primary" id="omniSetup" type="button">Set up OmniVoice</button>
          <button class="button" id="omniSetupCancel" type="button" hidden>Cancel setup</button>
          <button class="button" id="omniRefresh" type="button">Check status</button>
        </div>
        <pre class="omni-setup-log" id="omniSetupLog" hidden></pre>
      </div>
    </article>

    ${whisperModelCard()}
    ${whisperProgressPanel()}
    ${asrEngineCard()}
    <p class="card-note">Models download into AppData. Downloads run in the background, show real progress here and on the Dashboard, and can be canceled or retried. Switching keeps the current model active until the new one is ready.</p>
    <div class="page-actions"><button class="button primary" type="button" data-action="save-page">Save dictation settings</button></div>
  </div>`;
}

function modelCombo(id, value, providerSource, kind, placeholder = 'Choose a model or type a custom name') {
  return `<div class="combo" data-model-combo data-model-kind="${esc(kind)}" data-model-id="${esc(id)}" data-provider-source="${esc(providerSource)}"${kind === 'chat' ? ' data-url-source="chatUrl"' : ''}>
    <div class="combo-input-wrap">
      <input class="input combo-input" id="${esc(id)}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${esc(id)}List" autocomplete="off" spellcheck="false" placeholder="${esc(placeholder)}" value="${esc(value)}">
      <button type="button" class="combo-toggle" data-combo-toggle aria-label="Show models" tabindex="-1">▾</button>
    </div>
    <div class="combo-pop" id="${esc(id)}List" role="listbox" aria-label="Models" hidden>
      <div class="combo-status" data-combo-status hidden></div>
      <div class="combo-groups" data-combo-groups></div>
    </div>
    <small class="card-note combo-meta" data-combo-meta></small>
  </div>`;
}

function comboState(combo) {
  let state = comboStates.get(combo);
  if (!state) {
    state = {
      models: [],
      loaded: false,
      loading: false,
      error: '',
      filter: '',
      active: -1,
      options: [],
      requestId: 0,
      provider: ''
    };
    comboStates.set(combo, state);
  }
  return state;
}

function comboInput(combo) {
  return combo.querySelector('input[role="combobox"]');
}

function comboProvider(combo) {
  const source = combo.dataset.providerSource;
  const select = source ? document.getElementById(source) : null;
  return select?.value || '';
}

function modelMemoryKey(kind, provider) {
  return `${kind}:${provider}`;
}

function rememberComboValue(combo) {
  const provider = combo.dataset.provider || comboProvider(combo);
  const input = comboInput(combo);
  if (!provider || !input) return;
  modelMemory.set(modelMemoryKey(combo.dataset.modelKind, provider), input.value.trim());
}

function updateComboMeta(combo) {
  const state = comboState(combo);
  const meta = combo.querySelector('[data-combo-meta]');
  if (!meta) return;
  if (state.loading && !state.models.length) {
    meta.textContent = 'Loading models…';
  } else if (state.error) {
    meta.textContent = '';
  } else if (state.loaded) {
    const count = state.models.length;
    meta.textContent = `${count} model${count === 1 ? '' : 's'} available`;
  } else {
    meta.textContent = '';
  }
}

function groupedModels(provider, models) {
  const available = [...new Set((models || []).filter((model) => typeof model === 'string' && model.trim()))];
  const groups = [];
  const pinned = provider === FREELLMAPI_PROVIDER ? [...FREELLMAPI_RECOMMENDED] : [];
  if (pinned.length) groups.push({ title: 'Recommended', models: pinned });
  const pinnedSet = new Set(pinned);
  const remaining = available.filter((model) => !pinnedSet.has(model));
  if (provider !== FREELLMAPI_PROVIDER) {
    if (remaining.length) groups.push({ title: '', models: remaining.sort((a, b) => a.localeCompare(b)) });
    return groups;
  }

  const byProvider = new Map();
  for (const model of remaining) {
    const slash = model.indexOf('/');
    const colon = model.indexOf(':');
    let separator = slash;
    if (separator < 0 || (colon >= 0 && colon < separator)) separator = colon;
    const group = separator > 0 ? model.slice(0, separator) : 'Other';
    if (!byProvider.has(group)) byProvider.set(group, []);
    byProvider.get(group).push(model);
  }
  const names = [...byProvider.keys()].sort((a, b) => {
    if (a === 'Other') return 1;
    if (b === 'Other') return -1;
    return a.localeCompare(b);
  });
  for (const name of names) {
    const items = byProvider.get(name).sort((a, b) => a.localeCompare(b));
    if (items.length) groups.push({ title: name, models: items });
  }
  return groups;
}

function renderComboList(combo) {
  const state = comboState(combo);
  const input = comboInput(combo);
  const provider = comboProvider(combo);
  const status = combo.querySelector('[data-combo-status]');
  const groupsBox = combo.querySelector('[data-combo-groups]');
  if (!input || !status || !groupsBox) return;

  if (state.loading) {
    status.hidden = false;
    status.innerHTML = '<span class="combo-loading"><i></i>Loading models…</span>';
  } else if (state.error) {
    status.hidden = false;
    status.innerHTML = `<span class="combo-error">${esc(state.error)}</span> <button type="button" class="link-button" data-combo-retry>Retry</button>`;
  } else {
    status.hidden = true;
    status.innerHTML = '';
  }

  const filter = state.filter.trim().toLowerCase();
  const groups = groupedModels(provider, state.models)
    .map((group) => ({
      title: group.title,
      models: group.models.filter((model) => !filter || model.toLowerCase().includes(filter))
    }))
    .filter((group) => group.models.length);

  if (groups.length) {
    groupsBox.innerHTML = groups.map((group, groupIndex) => `<div class="combo-group">
      ${group.title ? `<div class="combo-group-title">${esc(group.title)}</div>` : ''}
      ${group.models.map((model, index) => `<div class="combo-option" role="option" id="${esc(combo.dataset.modelId)}Option${groupIndex}-${index}" data-combo-value="${esc(model)}" aria-selected="${input.value === model ? 'true' : 'false'}">${esc(model)}</div>`).join('')}
    </div>`).join('');
  } else if (!state.loading && !state.error) {
    const message = filter
      ? `No models match. Press Enter to use “${esc(input.value.trim())}” as a custom model.`
      : state.loaded ? 'The provider returned no models. Type a model name to use it anyway.' : 'Open the list to load models.';
    groupsBox.innerHTML = `<div class="combo-empty">${message}</div>`;
  } else {
    groupsBox.innerHTML = '';
  }

  state.options = [...groupsBox.querySelectorAll('[data-combo-value]')];
  const selected = state.options.findIndex((option) => option.dataset.comboValue === input.value);
  state.active = selected >= 0 ? selected : (state.options.length ? 0 : -1);
  state.options.forEach((option, index) => option.classList.toggle('is-active', index === state.active));
  if (state.active >= 0) input.setAttribute('aria-activedescendant', state.options[state.active].id);
  else input.removeAttribute('aria-activedescendant');
}

function setActiveComboOption(combo, index) {
  const state = comboState(combo);
  const input = comboInput(combo);
  if (!state.options.length) {
    state.active = -1;
    input?.removeAttribute('aria-activedescendant');
    return;
  }
  state.active = (index + state.options.length) % state.options.length;
  state.options.forEach((option, optionIndex) => option.classList.toggle('is-active', optionIndex === state.active));
  input?.setAttribute('aria-activedescendant', state.options[state.active].id);
  state.options[state.active].scrollIntoView({ block: 'nearest' });
}

function openCombo(combo, resetFilter = true) {
  const provider = comboProvider(combo);
  const pop = combo.querySelector('.combo-pop');
  const input = comboInput(combo);
  if (!pop || !input || !provider || provider === 'none') return;
  const state = comboState(combo);
  const providerChanged = state.provider && state.provider !== provider;
  if (providerChanged) {
    state.models = [];
    state.loaded = false;
    state.error = '';
  }
  state.provider = provider;
  if (resetFilter) state.filter = '';
  pop.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  renderComboList(combo);
  if (!state.loading || providerChanged) void refreshComboModels(combo);
}

function closeCombo(combo) {
  const pop = combo.querySelector('.combo-pop');
  const input = comboInput(combo);
  if (pop) pop.hidden = true;
  if (input) {
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
}

function selectComboValue(combo, value) {
  const input = comboInput(combo);
  if (!input) return;
  input.value = value;
  const provider = comboProvider(combo);
  if (provider) modelMemory.set(modelMemoryKey(combo.dataset.modelKind, provider), value);
  closeCombo(combo);
  settingsDirty = activePage === 'agent';
}

async function refreshComboModels(combo, { force = false } = {}) {
  const provider = comboProvider(combo);
  const state = comboState(combo);
  const input = comboInput(combo);
  if (!input) return;
  if (!provider || provider === 'none') {
    state.models = [];
    state.loaded = false;
    state.loading = false;
    state.error = '';
    updateComboMeta(combo);
    renderComboList(combo);
    return;
  }
  const requestId = ++state.requestId;
  state.provider = provider;
  state.loading = true;
  state.error = '';
  updateComboMeta(combo);
  renderComboList(combo);
  const config = {};
  const urlSource = combo.dataset.urlSource;
  if (urlSource) {
    const urlInput = document.getElementById(urlSource);
    if (urlInput?.value.trim()) config.url = urlInput.value.trim();
  }
  if (providerUsesKey(provider)) {
    const keyInput = combo.dataset.modelKind === 'fallback' ? $('#fallbackKey') : $('#chatKey');
    const typedKey = keyInput?.value.trim();
    if (typedKey) config.apiKey = typedKey;
  }
  try {
    const models = await api.listModels(provider, config, { force });
    if (requestId !== state.requestId || provider !== comboProvider(combo)) return;
    state.models = Array.isArray(models) ? models.filter((model) => typeof model === 'string' && model) : [];
    state.loaded = true;
    state.loading = false;
    state.error = '';
  } catch (error) {
    if (requestId !== state.requestId || provider !== comboProvider(combo)) return;
    state.models = [];
    state.loaded = false;
    state.loading = false;
    state.error = modelListMessage(provider, endpointLabel(config.url || settings.providers?.[provider]?.url), error);
  }
  updateComboMeta(combo);
  renderComboList(combo);
}

async function refreshAllModelCombos(options = {}) {
  await Promise.all($$('[data-model-combo]').map((combo) => refreshComboModels(combo, options)));
}

function restoreComboModel(kind, provider) {
  const combo = $(`[data-model-combo][data-model-kind="${kind}"]`);
  if (!combo) return;
  const input = comboInput(combo);
  if (!input) return;
  const remembered = modelMemory.get(modelMemoryKey(kind, provider));
  const configured = settings.providers?.[provider]?.model || '';
  input.value = remembered !== undefined ? remembered : configured || (provider === FREELLMAPI_PROVIDER ? 'auto' : '');
  const state = comboState(combo);
  state.models = [];
  state.loaded = false;
  state.loading = false;
  state.error = '';
  state.filter = '';
  state.active = -1;
  state.provider = provider;
  combo.dataset.provider = provider;
  updateComboMeta(combo);
  closeCombo(combo);
  renderComboList(combo);
}

function updateProviderControls() {
  const provider = $('#chatProvider')?.value || settings.chatProvider || 'local';
  const detect = $('#detectProvider');
  if (detect) detect.hidden = provider !== FREELLMAPI_PROVIDER;
  const key = $('#chatKey');
  if (key) key.placeholder = providerKeyPlaceholder(provider, Boolean(data.keyStatus?.[provider]));
}

function updateFallbackControls() {
  const select = $('#fallbackProvider');
  if (!select) return;
  const provider = select.value || 'none';
  const cloud = isCloudProvider(provider);
  const keySaved = Boolean(data.keyStatus?.[provider]);
  const modelField = $('#fallbackModelField');
  const keyField = $('#fallbackKeyField');
  const warning = $('#fallbackWarning');
  const hint = $('#fallbackHint');
  const keyInput = $('#fallbackKey');
  const toggleInput = $('#fallbackEnabled');
  if (modelField) modelField.hidden = provider === 'none';
  if (keyField) keyField.hidden = provider === 'none' || !cloud;
  if (keyInput) keyInput.placeholder = keySaved ? 'Saved securely · enter to replace' : 'Required';
  if (warning) {
    warning.hidden = !cloud;
    warning.textContent = cloud ? `Prompts will be sent to ${providerLabel(provider)} when the local model fails.` : '';
  }
  if (toggleInput) {
    const blocked = provider === 'none' || (cloud && !keySaved);
    toggleInput.disabled = blocked;
    if (blocked) toggleInput.checked = false;
  }
  if (hint) {
    hint.textContent = provider === 'none'
      ? 'No cloud fallback is used.'
      : cloud && !keySaved
        ? `Save an API key for ${providerLabel(provider)} to allow this cloud fallback.`
        : 'The fallback runs only when the local model fails before any desktop action starts.';
  }
}

function initializeModelCombos() {
  $$('[data-model-combo]').forEach((combo) => {
    if (combo.dataset.comboBound) return;
    combo.dataset.comboBound = '1';
    const input = comboInput(combo);
    const provider = comboProvider(combo);
    combo.dataset.provider = provider;
    if (provider && input?.value.trim() && !modelMemory.has(modelMemoryKey(combo.dataset.modelKind, provider))) {
      modelMemory.set(modelMemoryKey(combo.dataset.modelKind, provider), input.value.trim());
    }
    const state = comboState(combo);
    state.provider = provider;

    input.addEventListener('focus', () => openCombo(combo));
    input.addEventListener('click', () => openCombo(combo));
    input.addEventListener('input', () => {
      const activeProvider = comboProvider(combo);
      if (activeProvider) modelMemory.set(modelMemoryKey(combo.dataset.modelKind, activeProvider), input.value.trim());
      state.filter = input.value;
      const pop = combo.querySelector('.combo-pop');
      if (pop?.hidden) {
        const current = comboProvider(combo);
        if (current && current !== 'none') {
          pop.hidden = false;
          input.setAttribute('aria-expanded', 'true');
          void refreshComboModels(combo);
        }
      }
      renderComboList(combo);
    });
    input.addEventListener('keydown', (event) => {
      const pop = combo.querySelector('.combo-pop');
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (pop?.hidden) openCombo(combo);
        if (!state.options.length && state.loaded) renderComboList(combo);
        setActiveComboOption(combo, state.active < 0 ? 0 : state.active + (event.key === 'ArrowDown' ? 1 : -1));
        return;
      }
      if (event.key === 'Enter') {
        if (pop?.hidden) return;
        event.preventDefault();
        const option = state.options[state.active] || state.options[0];
        if (option) selectComboValue(combo, option.dataset.comboValue);
        else closeCombo(combo);
        return;
      }
      if (event.key === 'Escape') {
        if (!pop?.hidden) {
          event.preventDefault();
          event.stopPropagation();
          closeCombo(combo);
        }
        return;
      }
      if (event.key === 'Tab') closeCombo(combo);
    });

    const toggle = combo.querySelector('[data-combo-toggle]');
    if (toggle) {
      toggle.addEventListener('mousedown', (event) => event.preventDefault());
      toggle.addEventListener('click', () => {
        const pop = combo.querySelector('.combo-pop');
        if (pop?.hidden) openCombo(combo);
        else closeCombo(combo);
        input.focus();
      });
    }
    const pop = combo.querySelector('.combo-pop');
    if (pop) {
      pop.addEventListener('mousedown', (event) => event.preventDefault());
      pop.addEventListener('click', (event) => {
        const retry = event.target.closest('[data-combo-retry]');
        if (retry) {
          void refreshComboModels(combo, { force: true });
          return;
        }
        const option = event.target.closest('[data-combo-value]');
        if (option) selectComboValue(combo, option.dataset.comboValue);
      });
    }
  });
}

document.addEventListener('mousedown', (event) => {
  $$('[data-model-combo]').forEach((combo) => {
    if (!combo.contains(event.target)) closeCombo(combo);
  });
});

function agent() {
  const providers = settings.providers || {};
  const provider = settings.chatProvider || 'local';
  const config = providers[provider] || {};
  const keySaved = Boolean(data.keyStatus?.[provider]);
  const fallbackProvider = settings.fallbackProvider || 'none';
  const fallbackConfig = providers[fallbackProvider] || {};
  const fallbackCloud = isCloudProvider(fallbackProvider);
  const fallbackKeySaved = Boolean(data.keyStatus?.[fallbackProvider]);
  const fallbackBlocked = fallbackProvider === 'none' || (fallbackCloud && !fallbackKeySaved);
  const fallbackModel = fallbackProvider === 'none' ? '' : fallbackConfig.model || '';
  const providerOptions = Object.keys(providers).map((name) => `<option value="${esc(name)}" ${provider === name ? 'selected' : ''}>${esc(name === 'local' ? 'Local · Ollama' : providerLabel(name))}</option>`).join('');
  const fallbackOptions = ['none', ...Object.keys(providers).filter((name) => name !== 'local')]
    .map((name) => `<option value="${esc(name)}" ${fallbackProvider === name ? 'selected' : ''}>${esc(name === 'none' ? 'None' : providerLabel(name))}</option>`).join('');
  return `${heading('Agent', 'Choose a model and the actions it can request.')}
  <div class="page-stack">
    <article class="card"><h2 class="card-title">Agent shortcut</h2><p class="card-note">Hold both keys to ask. Releasing either sends the request. Alt shortcuts are detected but Windows may also react to them.</p><div class="row-side"><button class="button" data-edit-hotkey="agent">Edit · ${esc(settings.agentHotkey || 'Alt+Q')}</button>${toggle('page-agentEnabled', settings.agentEnabled !== false, 'Enable agent', 'agentEnabled')}</div></article>
    <article class="card"><h2 class="card-title">Voice commands</h2><p class="card-note">Choose when Agent voice commands can use desktop tools. The setting is read on every command.</p>
      <label class="field" style="margin-top:12px">Desktop tool routing<select class="select" id="voiceCommandMode">${VOICE_COMMAND_MODES.map(([id, label]) => `<option value="${id}" ${(settings.voiceCommandMode || 'smart') === id ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>
      ${VOICE_COMMAND_MODES.map(([id, label, detail]) => `<p class="card-note"><b>${esc(label)}</b> — ${esc(detail)}</p>`).join('')}
    </article>
    <article class="card"><h2 class="card-title">Provider</h2>
      <div class="form-grid">
        <label class="field">Provider<select class="select" id="chatProvider">${providerOptions}</select></label>
        <div class="field"><label for="chatUrl">Base URL</label><div class="input-action"><input class="input" id="chatUrl" value="${esc(config.url || '')}"><button class="button" id="detectProvider" type="button" data-action="detect-provider" ${provider === FREELLMAPI_PROVIDER ? '' : 'hidden'}>Detect</button></div><small class="card-note">Remote addresses must use HTTPS. http:// is allowed only for localhost.</small></div>
        <div class="field"><label for="chatModel">Model</label>${modelCombo('chatModel', config.model || '', 'chatProvider', 'chat')}</div>
        <label class="field">API key<input class="input" id="chatKey" type="password" autocomplete="off" placeholder="${providerKeyPlaceholder(provider, keySaved)}"></label>
        <label class="field">Fallback provider<select class="select" id="fallbackProvider">${fallbackOptions}</select></label>
        <div class="field" id="fallbackModelField" ${fallbackProvider === 'none' ? 'hidden' : ''}><label for="fallbackModel">Fallback model</label>${modelCombo('fallbackModel', fallbackModel, 'fallbackProvider', 'fallback')}</div>
        <label class="field" id="fallbackKeyField" ${fallbackProvider === 'none' || !fallbackCloud ? 'hidden' : ''}>Fallback API key<input class="input" id="fallbackKey" type="password" autocomplete="off" placeholder="${fallbackKeySaved ? 'Saved securely · enter to replace' : 'Required'}"></label>
        <label class="field">Use fallback if local fails<div>${toggle('fallbackEnabled', Boolean(settings.fallbackEnabled) && !fallbackBlocked, 'Enable fallback', 'fallbackEnabled')}</div></label>
      </div>
      <p class="card-note fallback-warning" id="fallbackWarning" ${fallbackCloud ? '' : 'hidden'}>${fallbackCloud ? esc(`Prompts will be sent to ${providerLabel(fallbackProvider)} when the local model fails.`) : ''}</p>
      <p class="card-note" id="fallbackHint">${esc(fallbackProvider === 'none' ? 'No cloud fallback is used.' : fallbackCloud && !fallbackKeySaved ? `Save an API key for ${providerLabel(fallbackProvider)} to allow this cloud fallback.` : 'The fallback runs only when the local model fails before any desktop action starts.')}</p>
      <div class="row-side" style="margin-top:14px"><button class="button" data-action="test-provider">Test connection</button><button class="button" data-action="refresh-models">Refresh models</button><span id="providerStatus" class="card-note"></span></div>
    </article>
    ${provider === 'local' ? ollamaSetupCard() : ''}
    <article class="card"><h2 class="card-title">Full access</h2>
      <div class="row"><div class="row-main"><b>Full access</b><small>Full access: Agent runs every action without asking. Tool schema, folder limits, and HTTPS checks still apply.</small></div>${toggle('agentFullAccess', settings.agentFullAccess === true, 'Full access: Agent runs every action without asking', 'agentFullAccess')}</div>
      <p class="card-note">When off, the Permission Mode below controls approvals.</p>
    </article>
    <article class="card"><h2 class="card-title">Permission Mode</h2><p class="card-note">Choose how Agent Mode handles desktop permissions. Routine actions can run without a prompt; sensitive actions always ask.</p>
      <label class="field" style="margin-top:12px">Permission Mode<select class="select" id="permissionMode">${PERMISSION_MODES.map(([id, label]) => `<option value="${id}" ${(settings.permissionMode || 'ask') === id ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>
      <p id="permissionModeNote" class="card-note">${esc(PERMISSION_MODES.find(([id]) => id === (settings.permissionMode || 'ask'))?.[2] || '')}</p>
      <div class="rows-card" style="padding:0;margin-top:14px">${PERMISSION_CATEGORIES.map(([id, label, detail]) => `<div class="row"><div class="row-main"><b>${esc(label)}</b><small>${esc(detail)}</small></div><div class="row-side">${toggle(`permission-${id}`, settings.permissionCustom?.[id] === true, `${label} permission`, '', '', id)}</div></div>`).join('')}</div>
      <p class="card-note">Custom switches apply when Permission Mode is set to Custom. Other routine actions still ask.</p>
      <div class="divider"></div>
      <div class="row"><div class="row-main"><b>Sensitive actions</b><small>${esc(SENSITIVE_PERMISSION_LABELS.join('; '))}</small></div><span class="badge">Always ask</span></div>
      <div class="row-side" style="margin-top:12px"><button class="button danger" data-action="reset-permissions">Reset saved permissions</button><span class="card-note">Returns to Ask Every Time.</span></div>
    </article>
    <button class="button primary" data-action="save-page">Save agent settings</button>
  </div>`;
}

function apps() {
  const names = data.apps || [];
  return `${heading('Apps', 'Your local app catalog and connected tools.')}
  <div class="section-head"><h2>Discovered apps</h2><button class="button" data-action="refresh-apps">Refresh</button></div>
  <div class="card app-list">${names.length ? names.map((name) => `<div class="app-row"><span class="row-icon">${icon('M4 4h16v16H4zM8 8h8v8H8z')}</span><b>${esc(name)}</b>${chip('Start menu')}</div>`).join('') : '<div class="empty">App discovery is loading. Refresh to scan the Start menu.</div>'}</div>
  <div class="section-head"><h2>MCP connections</h2></div>
  <article class="card"><div class="row"><span class="row-icon">${icon('M5 12h14M12 5v14')}</span><div class="row-main"><b>Model Context Protocol</b><small>No MCP servers are configured for this profile.</small></div>${chip('Disconnected')}</div><p class="card-note">Voxa currently uses local app discovery and built-in approved actions.</p></article>`;
}

function settingsPage() {
  const hotkey = data.hotkey || {};
  const health = data.health || {};
  return `${heading('Settings', 'Personalize your workspace.')}
  <div class="page-stack">
    <article class="card"><h2 class="card-title">Profile</h2><div class="form-grid"><label class="field">Display name<input class="input" id="displayName" value="${esc(settings.displayName || data.userName || '')}"></label><label class="field">Community URL<input class="input" id="communityUrl" value="${esc(settings.communityUrl || '')}" placeholder="Optional HTTPS link"></label></div><div class="row-side" style="margin-top:12px"><button class="button primary" data-action="save-profile">Save profile</button></div></article>
    <article class="card"><h2 class="card-title">Preferences</h2>
      <div class="row"><div class="row-main"><b>Start with Windows</b><small>Keep Voxa ready in the tray.</small></div>${toggle('startup', Boolean(settings.startWithWindows), 'Start with Windows', 'startWithWindows')}</div>
      <div class="row"><div class="row-main"><b>Spoken replies</b><small>Use the Windows built-in voice.</small></div>${toggle('spokenRepliesSettings', settings.spokenReplies !== false, 'Spoken replies', 'spokenReplies')}<button class="button" data-action="test-voice">Test voice</button></div>
      <div class="row"><div class="row-main"><b>Animated companion</b><small>The companion reacts to listening, thinking, replies, and errors in the island.</small></div>${toggle('companionEnabled', settings.companionEnabled !== false, 'Animated companion', 'companionEnabled')}</div>
      <div class="row"><div class="row-main"><b>Pause listening</b><small>Ignore the shortcuts and leave the notch resting until you resume.</small></div>${toggle('paused', settings.paused === true, 'Pause listening', 'paused')}</div>
      <div class="row"><div class="row-main"><b>Overlay style</b><small>Island floats below the work area; Notch stays attached to the top edge.</small></div><div class="row-side"><select class="select" id="overlayStyle" aria-label="Overlay style"><option value="island" ${settings.overlayStyle !== 'notch' ? 'selected' : ''}>Island</option><option value="notch" ${settings.overlayStyle === 'notch' ? 'selected' : ''}>Notch</option></select><button class="button" data-action="save-page">Save appearance</button></div></div>
      <div class="row"><div class="row-main"><b>Alert toast display</b><small>How long an unread-event toast stays up before it sinks away.</small></div><div class="row-side"><select class="select" id="feedToastSeconds" aria-label="Alert toast display">${[2, 4, 6, 8, 12].map((n) => `<option value="${n}" ${settings.feedToastSeconds === n ? 'selected' : ''}>${n} s</option>`).join('')}</select></div></div>
      <div class="row"><div class="row-main"><b>Alert feed display</b><small>How long the open alert feed stays up before it collapses on its own.</small></div><div class="row-side"><select class="select" id="feedDwellSeconds" aria-label="Alert feed display">${[4, 8, 12, 20, 30].map((n) => `<option value="${n}" ${settings.feedDwellSeconds === n ? 'selected' : ''}>${n} s</option>`).join('')}</select></div></div>
      <div class="row"><div class="row-main"><b>Media snooze</b><small>How long a stop press keeps the now-playing pill away.</small></div><div class="row-side"><select class="select" id="mediaSnoozeMinutes" aria-label="Media snooze">${[1, 3, 5, 10, 15].map((n) => `<option value="${n}" ${settings.mediaSnoozeMinutes === n ? 'selected' : ''}>${n} min</option>`).join('')}</select></div></div>
    </article>
    <article class="card"><h2 class="card-title">Notch</h2>
      <div class="row"><div class="row-main"><b>Resting size</b><small>The size of the idle pill. Answers, chats, and approvals always open wide enough for their controls.</small></div><div class="row-side"><select class="select" id="notchSize" aria-label="Resting size">${[['auto', 'Auto'], ['compact', 'Compact'], ['medium', 'Medium'], ['expanded', 'Expanded']].map(([value, label]) => `<option value="${value}" ${(settings.notchSize || 'auto') === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div></div>
      <div class="row"><div class="row-main"><b>Scale · <span id="notchScaleVal">${settings.notchScale ?? 100}%</span></b><small>Grow or shrink the whole notch and its mascot together.</small></div><div class="row-side"><input class="range" type="range" id="notchScale" min="80" max="120" step="5" value="${settings.notchScale ?? 100}" style="width:170px" aria-label="Notch scale"></div></div>
      <div class="row"><div class="row-main"><b>Screen position</b><small>Left, center, or right edge of the current display.</small></div><div class="row-side"><select class="select" id="notchPosition" aria-label="Screen position">${[['left', 'Left'], ['center', 'Center'], ['right', 'Right']].map(([value, label]) => `<option value="${value}" ${(settings.notchPosition || 'center') === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div></div>
      <div class="row"><div class="row-main"><b>Top offset · <span id="notchOffsetYVal">${settings.notchOffsetY ?? 0}px</span></b><small>Nudge the notch down from the top edge.</small></div><div class="row-side"><input class="range" type="range" id="notchOffsetY" min="0" max="64" step="2" value="${settings.notchOffsetY ?? 0}" style="width:170px" aria-label="Top offset"></div></div>
      <div class="row"><div class="row-main"><b>When idle</b><small>Auto hide after a reply, or keep a resting notch on screen.</small></div><div class="row-side"><select class="select" id="notchBehavior" aria-label="When idle"><option value="auto" ${settings.notchBehavior !== 'stay-open' ? 'selected' : ''}>Auto hide</option><option value="stay-open" ${settings.notchBehavior === 'stay-open' ? 'selected' : ''}>Stay open</option></select></div></div>
      <div class="row"><div class="row-main"><b>Companion</b><small>Which character sits in the notch.</small></div><div class="row-side"><select class="select" id="notchCast" aria-label="Companion">${[['bob', 'Bob'], ['girl', 'Girl'], ['boy', 'Boy'], ['couple', 'Couple']].map(([value, label]) => `<option value="${value}" ${(settings.notchCast || 'bob') === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div></div>
      <div class="row"><div class="row-main"><b>Palette</b><small>Auto picks the palette that matches the companion.</small></div><div class="row-side"><select class="select" id="notchPalette" aria-label="Palette">${[['auto', 'Auto'], ['wine', 'Wine'], ['ember', 'Ember'], ['mint', 'Mint'], ['sky', 'Sky'], ['plum', 'Plum'], ['brick', 'Brick'], ['boy', 'Boy']].map(([value, label]) => `<option value="${value}" ${(settings.notchPalette || 'auto') === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div></div>
      <div class="row"><div class="row-main"><b>Companion follows cursor</b><small>Let the character's eyes follow the pointer across the screen.</small></div>${toggle('companionFollow', settings.companionFollow !== false, 'Companion follows cursor', 'companionFollow')}</div>
      <div class="row"><div class="row-main"><b>Rings and effects</b><small>Listening rings and the thinking orbit around the companion.</small></div>${toggle('notchFx', settings.notchFx !== false, 'Rings and effects', 'notchFx')}</div>
      <div class="row"><div class="row-main"><b>Motion</b><small>Notch transitions and in-out animations. Match Windows follows the system animation setting.</small></div><div class="row-side"><select class="select" id="notchMotion" aria-label="Motion">${[['on', 'On'], ['system', 'Match Windows'], ['off', 'Off']].map(([value, label]) => `<option value="${value}" ${(settings.notchMotion || 'on') === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div></div>
      <div class="row"><div class="row-main"><b>Couple affection</b><small>Let the pair glance and react to each other while idle.</small></div>${toggle('companionAffection', settings.companionAffection !== false, 'Couple affection', 'companionAffection')}</div>
      <div class="row"><div class="row-main"><b>Mini equalizer</b><small>Show the animated bars in the compact now-playing pill.</small></div>${toggle('mediaEqualizer', settings.mediaEqualizer !== false, 'Mini equalizer', 'mediaEqualizer')}</div>
      <div class="row"><div class="row-main"><b>Album art</b><small>Show the session artwork in the media card and pill.</small></div>${toggle('mediaArt', settings.mediaArt !== false, 'Album art', 'mediaArt')}</div>
      <div class="row"><div class="row-main"><b>Tint the notch</b><small>Let the media card borrow its colour from the artwork.</small></div>${toggle('mediaTint', settings.mediaTint !== false, 'Tint the notch', 'mediaTint')}</div>
      <div class="row"><div class="row-main"><b>Only these media apps</b><small>Comma-separated app names. Leave blank to accept every player.</small></div><div class="row-side"><input class="input" id="mediaInclude" style="width:240px" aria-label="Only these media apps" placeholder="spotify, chrome" value="${esc(settings.mediaInclude || '')}"></div></div>
      <div class="row"><div class="row-main"><b>Ignore these media apps</b><small>Comma-separated app names that should never open the media card.</small></div><div class="row-side"><input class="input" id="mediaIgnore" style="width:240px" aria-label="Ignore these media apps" placeholder="vlc" value="${esc(settings.mediaIgnore || '')}"></div></div>
      <div class="gallery-control" role="group" aria-label="Notch previews" style="margin-top:6px">
        <b>Preview</b>
        <div class="gallery-row"><span class="gallery-label">States</span>${notchPreviewStates().map(([status, label, detail]) => `<button class="button" data-preview-status="${status}" data-preview-detail="${esc(detail)}">${label}</button>`).join('')}</div>
        <div class="gallery-row"><span class="gallery-label">Resting size</span>${[['compact', 'Compact'], ['medium', 'Medium'], ['expanded', 'Expanded']].map(([size, label]) => `<button class="button" data-preview-size="${size}">${label}</button>`).join('')}</div>
        <div class="gallery-row"><span class="gallery-label">Pills</span><button class="button" data-preview-pill="download">Download pill</button><button class="button" data-preview-pill="toast">Alert toast</button><button class="button" data-preview-clear>Clear preview</button></div>
        <p class="gallery-hint">Samples appear on the real notch with sample data. They clear on their own, or stay until you pick Clear preview while the notch is set to stay open. Pill demos are inert and never stop a real download or alert.</p>
      </div>
      <div class="row-side" style="margin-top:12px"><button class="button primary" data-action="save-page">Save notch settings</button></div>
    </article>
    <article class="card"><h2 class="card-title">Updates</h2>
      <div class="row"><div class="row-main"><b id="updateCurrentVersion">Current version</b><small id="updateStatusText">Not checked yet.</small></div><div class="row-side"><button class="button" id="updateCheck" data-action="update-check">Check for updates</button><button class="button primary" id="updateDownload" data-action="update-download" hidden>Download update</button><button class="button primary" id="updateInstall" data-action="update-install" hidden>Restart and install</button></div></div>
      <div id="updateProgress" hidden><div class="progress-track"><i id="updateProgressBar"></i></div><p class="card-note" id="updateProgressText"></p></div>
      <p class="card-note" id="updateReleaseNotes" style="white-space:pre-wrap" hidden></p>
      <div class="row"><div class="row-main"><b>Automatically check for updates</b><small>Check GitHub Releases after launch and every six hours.</small></div>${toggle('autoCheckUpdates', settings.autoCheckUpdates !== false, 'Automatically check for updates', 'autoCheckUpdates')}</div>
    </article>
    <article class="card"><h2 class="card-title">Diagnostics</h2><div class="row-side"><span class="badge info">Mode · ${esc(settings.mode || 'agent')}</span><span class="badge ${hotkey.mode === 'uiohook' ? 'good' : 'bad'}">Hotkey · ${esc(hotkey.mode || 'Unknown')}</span>${healthChip('settingsHealthOllama', serviceStatus(health.ollama, 'Ollama'))}${healthChip('settingsHealthWhisper', speechChipStatus())}</div><p class="card-note">${esc(hotkey.error || 'Global shortcuts are active.')}</p><div class="row-side" style="margin:12px 0"><button class="button" data-action="test-overlay">Test overlay</button><button class="button" data-action="test-voice">Test voice</button><button class="button" data-page-link="logs">Open logs</button></div></article>
  </div>`;
}

function about() {
  return `${heading(`About ${api.appName}`, 'A calm voice workspace for everyday work.')}
  <div class="page-stack">
    <article class="card about-hero">
      <div class="about-brand"><span class="brand-mark"><svg viewBox="0 0 32 32"><path d="M5 17h5l3-8 6 15 3-7h5"/></svg></span><div><h2>${esc(api.appName)}</h2><p>Version ${esc(data.appVersion || '1.0.0')}</p></div></div>
      <p class="card-note">Voice notes, focused dictation, and approved desktop actions in one local workspace.</p>
    </article>
    <article class="card rows-card">
      <div class="row"><div class="row-main"><b>Privacy</b><small>Audio and turn history stay on this computer unless you choose a cloud model or transcription provider.</small></div></div>
      <div class="row"><div class="row-main"><b>Current mode</b><small>Chosen in Home, applied to every shortcut.</small></div><span class="badge info">${esc(settings.mode || 'agent')}</span></div>
      <div class="row"><div class="row-main"><b>Storage</b><small>Settings, logs, and history live in your local Voxa data folder.</small></div></div>
    </article>
    <article class="card rows-card">
      <div class="row"><div class="row-main"><b>Open logs</b><small>Inspect activation, microphone, and tool events.</small></div><button class="button" data-page-link="logs">Logs</button></div>
      <div class="row"><div class="row-main"><b>Settings</b><small>Companion, overlay, and update preferences.</small></div><button class="button" data-page-link="settings">Settings</button></div>
    </article>
  </div>`;
}

function filteredLogLines() {
  const query = logQuery.trim().toLowerCase();
  return (data.activationLogs || [])
    .filter((line) => !query || String(line).toLowerCase().includes(query));
}

function logsSummary(matchCount) {
  const loaded = (data.activationLogs || []).length;
  const total = Math.max(loaded, Number(logsTotal) || 0);
  if (logQuery.trim()) {
    const matches = countLabel(matchCount, 'matching line');
    return total > loaded ? `${matches} in the last ${loaded} of ${total} lines.` : `${matches} of ${total}.`;
  }
  if (!loaded) return 'No lines loaded.';
  if (total > loaded) return `Showing the last ${loaded} of ${total} lines · older lines available.`;
  return `Showing all ${countLabel(total, 'line')}.`;
}

function logsEmptyText() {
  return logQuery.trim() ? 'No matching lines.' : 'No log lines yet.';
}

function logsPage() {
  const filtered = filteredLogLines();
  return `${heading('Logs', 'Activation, microphone, transcription, model, and tool events.')}
  <div class="page-stack"><article class="card"><div class="row-side"><input id="logFilter" class="input" aria-label="Filter logs" placeholder="Filter logs" value="${esc(logQuery)}"><span class="card-note">Saved to your local activation log.</span><button class="button" id="refreshLogs">Refresh</button></div><pre class="log-box" id="logsPage" ${filtered.length ? '' : 'hidden'}>${esc(filtered.join('\n'))}</pre><div class="empty" id="logsEmpty" ${filtered.length ? 'hidden' : ''}>${logsEmptyText()}</div>
  <div class="row-side" style="margin-top:10px;justify-content:space-between"><span class="card-note" id="logsSummary">${esc(logsSummary(filtered.length))}</span>${logsHasMore ? '<button class="button" id="loadMoreLogs">Load more</button>' : ''}</div></article></div>`;
}

function renderLogFilter() {
  const filtered = filteredLogLines();
  const box = $('#logsPage');
  if (!box) return;
  box.textContent = filtered.join('\n');
  box.hidden = filtered.length === 0;
  const empty = $('#logsEmpty');
  if (empty) {
    empty.hidden = filtered.length > 0;
    empty.textContent = logsEmptyText();
  }
  const summary = $('#logsSummary');
  if (summary) summary.textContent = logsSummary(filtered.length);
}

const renderers = {
  dashboard,
  insights,
  history: historyPage,
  dictation,
  agent,
  apps,
  logs: logsPage,
  settings: settingsPage,
  about
};

function updateProfileGuard() {
  const bar = $('#profileGuard');
  if (!bar) return;
  const guard = data.profileGuard;
  if (!guard?.tooNew) {
    bar.hidden = true;
    bar.textContent = '';
    return;
  }
  bar.hidden = false;
  bar.textContent = `Settings are read-only. This profile was created by a newer Voxa (settings v${guard.foundVersion}; this build supports v${guard.supportedVersion}). Update Voxa to change settings. Your file was not modified.`;
}

function renderAll() {
  updateProfileGuard();
  for (const [name, render] of Object.entries(renderers)) {
    const page = $(`#page-${name}`);
    if (page) page.innerHTML = render();
  }
  wire();
  updateShell();
  updateUpdaterUi();
}

// Inline toggles save only their own setting, so a full re-render must not
// discard values the user has typed but not saved yet. Capture text/select
// fields (including hidden pages) and put the values back after rendering.
// Checkboxes are excluded: every toggle saves immediately, so a re-render must
// keep them in sync with the saved setting, including duplicate cross-page
// toggles such as the dashboard mode cards.
function captureFieldValues() {
  const saved = [];
  for (const field of $$('input, select, textarea')) {
    if (!field.id || field.type === 'checkbox' || field.type === 'radio') continue;
    saved.push({
      page: field.closest('.page')?.id || '',
      id: field.id,
      tag: field.tagName,
      type: field.type,
      value: field.value
    });
  }
  return saved;
}

function restoreFieldValues(saved) {
  for (const entry of saved) {
    const page = entry.page ? document.getElementById(entry.page) : document;
    const field = page?.querySelector(`#${CSS.escape(entry.id)}`);
    if (!field || field.tagName !== entry.tag || field.type !== entry.type) continue;
    if (field.tagName === 'SELECT') {
      if ([...field.options].some((option) => option.value === entry.value)) field.value = entry.value;
    } else {
      field.value = entry.value;
      // Range labels are updated by oninput; run the handler directly so a
      // restored draft (for example 110%) does not sit next to a stale
      // "100%" label or count as a new unsaved edit.
      if (field.type === 'range' && typeof field.oninput === 'function') field.oninput();
    }
  }
}

function refreshPage(name) {
  const render = renderers[name];
  const page = $(`#page-${name}`);
  if (!render || !page) return;
  page.innerHTML = render();
  wire();
  updateShell();
  updateUpdaterUi();
}

function updateShell() {
  const name = settings.displayName || data.userName || 'User';
  $('#sideName').textContent = name;
  $('#sideAvatar').textContent = name[0]?.toUpperCase() || 'V';
  $('#brandName').textContent = api.appName;
  document.title = api.appName;
  $('#tierBadge').textContent = isCloudProvider(settings.chatProvider) ? 'CLOUD' : 'LOCAL';
  updateDockHint();
  const community = $('#community');
  if (community) {
    community.hidden = !settings.communityUrl;
    community.href = settings.communityUrl || '#';
  }
  const provider = settings.chatProvider || 'local';
  const providerName = providerLabel(provider);
  const chat = data.health?.chat;
  const chatOk = chat ? Boolean(chat.ok) : Boolean(data.health?.ollama?.ok);
  const needsKey = providerNeedsKey(provider) && !data.keyStatus?.[provider];
  const whisperStatus = data.health?.whisper?.status;
  const whisperPercent = data.health?.whisper?.progress?.percent;
  const asrStatus = data.health?.asr?.status;
  const asrPercent = data.health?.asr?.progress?.percent;
  const speechStatus = optionalAsrSelected() ? asrStatus : whisperStatus;
  const speechPercent = optionalAsrSelected() ? asrPercent : whisperPercent;
  const preparing = speechStatus === 'downloading' || speechStatus === 'loading' || speechStatus === 'preparing';
  const statusBad = !chatOk && !preparing;
  for (const dot of $$('#appStatus, #appStatusDock')) dot.classList.toggle('bad', statusBad);
  const statusText = preparing
    ? speechStatus === 'downloading'
      ? speechPercent == null ? 'Downloading speech model' : `Downloading speech model ${speechPercent}%`
      : 'Loading speech model'
    : chatOk ? `${providerName} and ready` : needsKey ? `${providerName} key required` : provider === 'local' ? 'Check local services' : `${providerName} unavailable`;
  for (const label of $$('#appStatusText, #appStatusTextDock')) label.textContent = statusText;
  updateDockHint();
  updateHealthBadges();
  updateWhisperModelControls();
  updateWhisperProgress();
  updateKokoroCard();
  updateKokoroProgress();
  updateAsrControls();
  updateOllamaSetup();
}

function startMicMonitor() {
  if (monitorActive) return;
  monitorActive = true;
  api.microphoneMonitor(true, settings.microphoneId || '').catch((error) => {
    monitorActive = false;
    if (activePage === 'dictation') note(`Microphone monitor: ${error.message}`);
  });
}

function updateDockHint() {
  const hint = $('#dockHint');
  if (!hint) return;
  const keys = (value, fallback) => String(value || fallback).split('+').map((key) => keycap(key)).join(' + ');
  hint.innerHTML = `<span>Hold ${keys(settings.dictationHotkey, 'Ctrl+Q')} to dictate</span><span>·</span><span>Hold ${keys(settings.agentHotkey, 'Alt+Q')} to ask</span>`;
}

function stopMicMonitor() {
  if (!monitorActive) return;
  monitorActive = false;
  api.microphoneMonitor(false).catch(() => {});
}

async function refreshMicrophones() {
  try {
    const list = await api.microphones();
    settings._microphones = list;
    const select = $('#mic');
    if (select) {
      const selected = settings.microphoneId || '';
      select.innerHTML = '<option value="">System default</option>' + list.map((item) => `<option value="${esc(item.id)}" ${selected === item.id ? 'selected' : ''}>${esc(item.label)}</option>`).join('');
    }
    return list;
  } catch (error) {
    note(`Could not list microphones: ${error.message}`);
    return [];
  }
}

function nav(page, force = false, historyMode = 'push') {
  if (!renderers[page]) page = 'dashboard';
  const previous = activePage;
  activePage = page;
  $$('.nav-item').forEach((button) => {
    button.classList.toggle('active', button.dataset.page === page);
    if (button.dataset.page === page) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  $$('.page').forEach((section) => section.classList.toggle('active', section.id === `page-${page}`));
  $('.page-scroll').scrollTop = 0;
  const hash = `#${page}`;
  try {
    if (historyMode === 'replace' || (historyMode === 'push' && !historyReady)) {
      window.history.replaceState(null, '', hash);
      historyReady = true;
    } else if (historyMode === 'push' && window.location.hash !== hash) {
      window.history.pushState(null, '', hash);
    }
  } catch {
    try {
      if (historyMode !== 'none') window.location.hash = page;
    } catch {}
  }
  if (previous === page && !force) return;
  if (previous === 'dashboard' && page !== 'dashboard' && data.gallery) {
    gallerySequenceToken += 1;
    gallerySequenceRunning = false;
    gallerySlowMotion = false;
    void api.setOverlayOptions({ slowMotion: false }).catch(() => {});
    void api.previewOverlay('idle').catch(() => {});
  }
  if (previous === 'dictation') stopMicMonitor();
  if (page === 'dictation') {
    void refreshMicrophones();
    startMicMonitor();
  }
}

function collectPagePatch() {
  const patch = {};
  if (activePage === 'dictation') {
    patch.sttProvider = $('#sttProvider')?.value || settings.sttProvider;
    patch.sttCloudProvider = $('#sttCloudProvider')?.value || settings.sttCloudProvider;
    patch.sttModel = $('#sttModel')?.value || settings.sttModel;
    patch.performancePreset = $('#performancePreset')?.value || settings.performancePreset;
    patch.whisperModel = $('#whisper')?.value || settings.whisperModel;
    if (patch.performancePreset !== 'custom' && WHISPER_PRESETS[patch.performancePreset]?.model !== patch.whisperModel) {
      patch.performancePreset = 'custom';
    }
    patch.whisperDevice = $('#device')?.value || settings.whisperDevice;
    if ($('#asrEngine')) {
      patch.asrEngine = $('#asrEngine').value;
      patch.asrDevice = $('#asrDevice')?.value || settings.asrDevice;
      patch.asrComputeType = $('#asrComputeType')?.value || settings.asrComputeType;
      patch.asrLanguage = $('#asrLanguage')?.value ?? settings.asrLanguage;
      patch.asrChunkSeconds = Number($('#asrChunkSeconds')?.value ?? settings.asrChunkSeconds);
      patch.asrWordTimestamps = $('#asrWordTimestamps')?.checked ?? settings.asrWordTimestamps === true;
      patch.asrVad = $('#asrVad')?.checked ?? settings.asrVad !== false;
    }
    patch.microphoneId = $('#mic')?.value ?? settings.microphoneId;
    patch.ttsEngine = $('#ttsEngine')?.value || settings.ttsEngine;
    patch.ttsVoice = $('#ttsVoice')?.value || settings.ttsVoice;
    patch.ttsSpeed = parseFloat($('#ttsSpeed')?.value || settings.ttsSpeed || 1.0);
    patch.ttsVolume = parseFloat($('#ttsVolume')?.value || settings.ttsVolume || 1.0);
    patch.ttsOmniMode = $('#ttsOmniMode')?.value || settings.ttsOmniMode;
    patch.ttsOmniInstruct = $('#ttsOmniInstruct')?.value ?? settings.ttsOmniInstruct;
    patch.ttsOmniRefAudio = $('#ttsOmniRefAudio')?.value ?? settings.ttsOmniRefAudio;
    patch.ttsOmniRefText = $('#ttsOmniRefText')?.value ?? settings.ttsOmniRefText;
    patch.ttsOmniLanguage = $('#ttsOmniLanguage')?.value ?? settings.ttsOmniLanguage;
    patch.ttsFallbackEngine = $('#ttsFallbackEngine')?.value || settings.ttsFallbackEngine;
  } else if (activePage === 'agent') {
    const provider = $('#chatProvider')?.value || settings.chatProvider;
    const fallbackProvider = $('#fallbackProvider')?.value || settings.fallbackProvider || 'none';
    patch.chatProvider = provider;
    patch.activeMode = provider === 'local' ? 'local' : 'cloud';
    if (provider !== 'local') patch.lastCloudProvider = provider;
    patch.fallbackProvider = fallbackProvider;
    patch.fallbackEnabled = fallbackProvider === 'none' ? false : Boolean($('#fallbackEnabled')?.checked);
    const providersPatch = {
      [provider]: {
        url: $('#chatUrl')?.value || settings.providers?.[provider]?.url,
        model: $('#chatModel')?.value.trim() || settings.providers?.[provider]?.model
      }
    };
    if (fallbackProvider !== 'none' && fallbackProvider !== provider) {
      providersPatch[fallbackProvider] = {
        model: $('#fallbackModel')?.value.trim() || settings.providers?.[fallbackProvider]?.model
      };
    }
    patch.providers = providersPatch;
    if ($('#voiceCommandMode')) patch.voiceCommandMode = $('#voiceCommandMode').value;
    if ($('#permissionMode')) {
      patch.permissionMode = $('#permissionMode').value;
      patch.permissionCustom = {};
      PERMISSION_CATEGORIES.forEach(([id]) => {
        patch.permissionCustom[id] = $(`#permission-${id}`)?.checked ?? settings.permissionCustom?.[id] === true;
      });
    }
  } else if (activePage === 'settings') {
    patch.displayName = $('#displayName')?.value ?? settings.displayName;
    patch.communityUrl = $('#communityUrl')?.value ?? settings.communityUrl;
    patch.overlayStyle = $('#overlayStyle')?.value ?? settings.overlayStyle;
    patch.notchSize = $('#notchSize')?.value ?? settings.notchSize;
    patch.notchScale = Number($('#notchScale')?.value ?? settings.notchScale);
    patch.notchPosition = $('#notchPosition')?.value ?? settings.notchPosition;
    patch.notchOffsetY = Number($('#notchOffsetY')?.value ?? settings.notchOffsetY);
    patch.notchBehavior = $('#notchBehavior')?.value ?? settings.notchBehavior;
    patch.notchCast = $('#notchCast')?.value ?? settings.notchCast;
    patch.notchPalette = $('#notchPalette')?.value ?? settings.notchPalette;
    patch.notchMotion = $('#notchMotion')?.value ?? settings.notchMotion;
    patch.notchFx = document.querySelector('[data-setting="notchFx"]')?.checked ?? settings.notchFx;
    patch.companionAffection = document.querySelector('[data-setting="companionAffection"]')?.checked ?? settings.companionAffection;
    patch.mediaEqualizer = document.querySelector('[data-setting="mediaEqualizer"]')?.checked ?? settings.mediaEqualizer;
    patch.mediaArt = document.querySelector('[data-setting="mediaArt"]')?.checked ?? settings.mediaArt;
    patch.mediaTint = document.querySelector('[data-setting="mediaTint"]')?.checked ?? settings.mediaTint;
    patch.mediaInclude = $('#mediaInclude')?.value ?? settings.mediaInclude;
    patch.mediaIgnore = $('#mediaIgnore')?.value ?? settings.mediaIgnore;
    patch.feedToastSeconds = Number($('#feedToastSeconds')?.value ?? settings.feedToastSeconds);
    patch.feedDwellSeconds = Number($('#feedDwellSeconds')?.value ?? settings.feedDwellSeconds);
    patch.mediaSnoozeMinutes = Number($('#mediaSnoozeMinutes')?.value ?? settings.mediaSnoozeMinutes);
  }
  return patch;
}

async function savePage() {
  try {
    const patch = collectPagePatch();
    let savedKey = false;
    if (activePage === 'agent') {
      const provider = $('#chatProvider')?.value;
      const key = $('#chatKey')?.value.trim();
      if (provider && key) {
        await api.saveProviderKey(provider, key);
        savedKey = true;
        if (data.keyStatus) data.keyStatus[provider] = true;
      }
      const fallbackProvider = $('#fallbackProvider')?.value;
      const fallbackKey = $('#fallbackKey')?.value.trim();
      if (fallbackProvider && fallbackProvider !== 'none' && fallbackKey) {
        await api.saveProviderKey(fallbackProvider, fallbackKey);
        if (data.keyStatus) data.keyStatus[fallbackProvider] = true;
      }
    }
    const previousMicrophone = settings.microphoneId || '';
    const saved = await api.saveSettings(patch);
    settings = { ...settings, ...saved };
    data.settings = settings;
    settingsDirty = false;
    if ($('#chatKey')) $('#chatKey').value = '';
    if ($('#fallbackKey')) $('#fallbackKey').value = '';
    if (data.keyStatus) data.keyStatus[settings.chatProvider] = savedKey || Boolean(data.keyStatus?.[settings.chatProvider]);
    note('Saved.');
    renderAll();
    if (activePage === 'agent') {
      initializeModelCombos();
      updateProviderControls();
      updateFallbackControls();
      void refreshAllModelCombos({ force: true });
    }
    if (activePage === 'dictation' && previousMicrophone !== (settings.microphoneId || '') && monitorActive) {
      stopMicMonitor();
      startMicMonitor();
    }
  } catch (error) {
    note(friendlyError(error, 'Could not save settings.'));
  }
}

async function saveInlineToggle(input) {
  const previous = input.checked;
  // The save rebroadcasts hotkey-status, which re-renders Settings. Capture
  // drafts before the round-trip so a mixed inline/batch edit keeps them.
  const fieldValues = captureFieldValues();
  try {
    const patch = {};
    if (input.dataset.permission) {
      patch.permissionCustom = { [input.dataset.permission]: input.checked };
    } else if (input.dataset.tool) {
      patch.approval = { [input.dataset.tool]: input.checked };
    } else if (input.dataset.setting) {
      patch[input.dataset.setting] = input.checked;
      if (input.id === 'fallbackEnabled') {
        patch.fallbackProvider = $('#fallbackProvider')?.value || settings.fallbackProvider;
      }
    } else {
      return;
    }
    const saved = await api.saveSettings(patch);
    settings = { ...settings, ...saved };
    data.settings = settings;
    note('Saved.');
    renderAll();
    restoreFieldValues(fieldValues);
  } catch (error) {
    input.checked = !previous;
    note(friendlyError(error, 'Could not save that setting.'));
  }
}

async function loadWhisperSelection(model, presetId = '') {
  const target = String(model || '').trim();
  if (!target) return;
  const preset = presetId || whisperPresetForSelection(target);
  const saved = await api.saveSettings({
    whisperModel: target,
    performancePreset: preset
  });
  settings = { ...settings, ...saved };
  data.settings = settings;
  updateWhisperModelControls();
  const health = await api.loadWhisperModel(target);
  data.health = data.health || {};
  data.health.whisper = health;
  updateShell();
}

async function chooseWhisperModel(model) {
  const target = String(model || '').trim();
  if (!target) return;
  try {
    const info = whisperInfoFor(target);
    const saved = await api.saveSettings({ whisperModel: target, performancePreset: 'custom' });
    settings = { ...settings, ...saved };
    data.settings = settings;
    if (info.active) {
      note(`${info.label} is already the active model.`);
      updateWhisperModelControls();
      return;
    }
    if (info.downloaded === true) {
      await loadWhisperSelection(target, 'custom');
      note(`Switching to ${info.label} in the background.`);
      return;
    }
    updateWhisperModelControls();
    note(info.downloaded === false
      ? `${info.label} is selected. Choose Download to fetch it.`
      : `${info.label} is selected. Choose Download to start Whisper.`);
  } catch (error) {
    const select = $('#whisper');
    if (select) select.value = settings.whisperModel || '';
    updateWhisperModelControls();
    note(error.message || 'Could not select that Whisper model.');
  }
}

async function chooseWhisperPreset(presetId) {
  const preset = WHISPER_PRESETS[presetId];
  if (!preset) return;
  try {
    if (presetId === 'custom') {
      const saved = await api.saveSettings({ performancePreset: 'custom' });
      settings = { ...settings, ...saved };
      data.settings = settings;
      updateWhisperModelControls();
      note('Custom model selection enabled.');
      return;
    }
    const select = $('#whisper');
    if (select) select.value = preset.model;
    const info = whisperInfoFor(preset.model);
    const saved = await api.saveSettings({ whisperModel: preset.model, performancePreset: presetId });
    settings = { ...settings, ...saved };
    data.settings = settings;
    if (info.active) {
      note(`${info.label} is already the active model.`);
      updateWhisperModelControls();
      return;
    }
    if (info.downloaded === true) {
      await loadWhisperSelection(preset.model, presetId);
      note(`Switching to ${info.label} in the background.`);
      return;
    }
    updateWhisperModelControls();
    note(info.downloaded === false
      ? `${info.label} is selected. Choose Download to fetch it.`
      : `${info.label} is selected. Choose Download to start Whisper.`);
  } catch (error) {
    const select = $('#whisper');
    if (select) select.value = settings.whisperModel || '';
    const preset = $('#performancePreset');
    if (preset) preset.value = settings.performancePreset || 'custom';
    updateWhisperModelControls();
    note(error.message || 'Could not apply that performance preset.');
  }
}

function currentCombo(down) {
  const has = (prefix) => [...down.keys()].some((code) => code.startsWith(prefix));
  const parts = [];
  if (has('Control')) parts.push('Ctrl');
  if (has('Alt')) parts.push('Alt');
  if (has('Shift')) parts.push('Shift');
  if (has('Meta')) parts.push('Win');
  const keys = [...down.entries()].filter(([code]) => !/^(Control|Alt|Shift|Meta)/.test(code));
  const key = keys.length ? keys[keys.length - 1][1] : '';
  if (key) parts.push(key);
  return { value: parts.join('+'), key, modifiers: parts.length - (key ? 1 : 0) };
}

function keyToken(event) {
  if (event.code === 'Space') return 'Space';
  if (/^Key[A-Z]$/.test(event.code)) return event.code.slice(3);
  if (/^Digit[0-9]$/.test(event.code)) return event.code.slice(5);
  if (/^F([1-9]|1[0-2])$/.test(event.code)) return event.code;
  return '';
}

function editHotkey(mode, trigger) {
  const modal = document.createElement('div');
  modal.className = 'modal-shade';
  modal.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="hotkeyTitle" aria-describedby="hotkeyHelp"><h2 id="hotkeyTitle">Edit ${esc(mode)} shortcut</h2><p id="hotkeyHelp">Press a key combination. Ctrl+Space can conflict with Windows input switching; F9 and Alt+Q are safe defaults.</p><div class="row-side"><button class="button" data-hotkey-preset="F9">F9</button><button class="button" data-hotkey-preset="Alt+Q">Alt+Q</button><button class="button" data-hotkey-preset="Ctrl+Space">Ctrl+Space</button></div><button id="capture" class="button primary" style="width:100%;margin-top:12px">Click, then press your keys</button><div id="captureValue" style="padding:15px 0;color:var(--muted)">Waiting…</div><div id="hotkeyWarning" class="card-note"></div><div class="modal-actions"><button id="cancel" class="button">Cancel</button><button id="use" class="button primary" disabled>Use shortcut</button></div></div>`;
  document.body.append(modal);
  const previousFocus = trigger && typeof trigger.focus === 'function' ? trigger : document.activeElement;
  const capture = modal.querySelector('#capture');
  const valueBox = modal.querySelector('#captureValue');
  const warning = modal.querySelector('#hotkeyWarning');
  const use = modal.querySelector('#use');
  let value = '';
  const down = new Map();
  let closed = false;

  function update(valueToUse) {
    value = valueToUse;
    valueBox.textContent = value || 'Waiting…';
    use.disabled = !value;
    const other = mode === 'dictation' ? settings.agentHotkey : settings.dictationHotkey;
    warning.textContent = value && value === other
      ? 'That shortcut is already used by the other mode.'
      : value === 'Ctrl+Space'
        ? 'Ctrl+Space may also switch Windows keyboard layouts.'
        : '';
  }

  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('keyup', onKeyUp, true);
    modal.remove();
    if (previousFocus && document.contains(previousFocus)) previousFocus.focus();
  }

  function onKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'Tab') {
      const focusables = [...modal.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
      return;
    }
    if (document.activeElement !== capture) return;
    event.preventDefault();
    event.stopPropagation();
    if (/^(Control|Alt|Shift|Meta)/.test(event.code)) down.set(event.code, '');
    else {
      const token = keyToken(event);
      if (token) down.set(event.code, token);
    }
    const combo = currentCombo(down);
    if (combo.key && (combo.modifiers > 0 || /^F([1-9]|1[0-2])$/.test(combo.key))) update(combo.value);
  }

  function onKeyUp(event) {
    const capturing = document.activeElement === capture;
    if (capturing) {
      event.preventDefault();
      event.stopPropagation();
    }
    const combo = currentCombo(down);
    down.delete(event.code);
    if (capturing && combo.key && (combo.modifiers > 0 || /^F([1-9]|1[0-2])$/.test(combo.key))) update(combo.value);
  }

  modal.querySelectorAll('[data-hotkey-preset]').forEach((button) => {
    button.onclick = () => {
      down.clear();
      update(button.dataset.hotkeyPreset);
    };
  });
  capture.onclick = () => capture.focus();
  capture.addEventListener('blur', () => down.clear());
  modal.querySelector('#cancel').onclick = close;
  use.onclick = async () => {
    if (!value) return;
    use.disabled = true;
    try {
      const saved = await api.saveSettings({ [`${mode}Hotkey`]: value });
      settings = { ...settings, ...saved };
      data.settings = settings;
      close();
      note('Shortcut saved.');
      renderAll();
    } catch (error) {
      use.disabled = false;
      warning.textContent = error.message || 'That shortcut is not supported.';
    }
  };
  modal.addEventListener('click', (event) => {
    if (event.target === modal) close();
  });
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('keyup', onKeyUp, true);
  capture.focus();
}

function setUserMenuOpen(open) {
  const menu = $('#userDropdown');
  const button = $('#userMenu');
  if (!menu || !button) return;
  menu.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
  if (open) {
    menu.querySelector('[role="menuitem"]')?.focus();
  } else if (menu.contains(document.activeElement)) {
    button.focus();
  }
}

async function saveProfile() {
  await savePage();
}

function wire() {
  $$('.nav-item[data-page]').forEach((button) => {
    button.onclick = () => nav(button.dataset.page);
  });
  $$('[data-page-link]').forEach((button) => {
    button.onclick = () => nav(button.dataset.pageLink);
  });
  $$('[data-window]').forEach((button) => {
    button.onclick = () => {
      void api.windowAction(button.dataset.window).catch((error) => note(error.message));
    };
  });
  $$('[data-edit-hotkey]').forEach((element) => {
    element.onclick = (event) => {
      if (event.target.closest('.toggle')) return;
      editHotkey(element.dataset.editHotkey, element);
    };
    element.onkeydown = (event) => {
      if (event.target.closest('.toggle')) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      editHotkey(element.dataset.editHotkey, element);
    };
  });
  $$('.toggle input').forEach((input) => {
    input.onchange = () => {
      void saveInlineToggle(input);
    };
  });
  $$('[data-carousel]').forEach((button) => {
    button.onclick = () => $('#tips')?.scrollBy({ left: Number(button.dataset.carousel) * 354, behavior: 'smooth' });
  });
  $$('[data-preview-status]').forEach((button) => {
    button.onclick = async () => {
      try {
        await api.previewOverlay(button.dataset.previewStatus, button.dataset.previewDetail);
      } catch (error) {
        note(error.message);
      }
    };
  });
  $$('[data-preview-size]').forEach((button) => {
    button.onclick = async () => {
      try {
        await api.previewOverlay('idle', '', { size: button.dataset.previewSize });
      } catch (error) {
        note(error.message);
      }
    };
  });
  $$('[data-preview-pill]').forEach((button) => {
    button.onclick = async () => {
      try {
        await api.previewOverlay('idle', '', { pill: button.dataset.previewPill });
      } catch (error) {
        note(error.message);
      }
    };
  });
  $$('[data-preview-clear]').forEach((button) => {
    button.onclick = async () => {
      try {
        await api.previewOverlay('idle', '', { rest: true });
      } catch (error) {
        note(error.message);
      }
    };
  });
  $$('[data-gallery-slow]').forEach((button) => {
    button.onclick = () => {
      gallerySlowMotion = !gallerySlowMotion;
      button.setAttribute('aria-pressed', String(gallerySlowMotion));
      void api.setOverlayOptions({ slowMotion: gallerySlowMotion }).catch((error) => note(error.message));
    };
  });
  $$('[data-gallery-loop]').forEach((button) => {
    button.onclick = () => {
      galleryLoop = !galleryLoop;
      button.setAttribute('aria-pressed', String(galleryLoop));
    };
  });
  $$('[data-gallery-style]').forEach((button) => {
    button.onclick = async () => {
      try {
        const saved = await api.saveSettings({ overlayStyle: button.dataset.galleryStyle });
        settings = { ...settings, ...saved };
        data.settings = settings;
        note(`Overlay style · ${button.dataset.galleryStyle === 'notch' ? 'Notch' : 'Island'}`);
        refreshPage('dashboard');
      } catch (error) {
        note(error.message || 'Could not change the overlay style.');
      }
    };
  });

  const talk = $('#talkNow');
  if (talk) {
    talk.onclick = async () => {
      try {
        const result = await api.toggleTalk();
        talk.querySelector('span').textContent = result.active ? 'Stop' : 'Talk now';
      } catch (error) {
        note(error.message);
      }
    };
  }

  const sidebarToggle = $('#sidebarToggle');
  if (sidebarToggle) {
    sidebarToggle.onclick = () => {
      const collapsed = document.body.classList.toggle('sidebar-compact');
      try {
        localStorage.setItem('voxa.sidebarCompact', collapsed ? '1' : '0');
      } catch { /* storage unavailable — visual-only preference */ }
      sidebarToggle.setAttribute('aria-pressed', String(collapsed));
      sidebarToggle.setAttribute('title', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    };
  }
  const userMenu = $('#userMenu');
  if (userMenu) {
    userMenu.onclick = (event) => {
      event.stopPropagation();
      const dropdown = $('#userDropdown');
      if (dropdown) setUserMenuOpen(dropdown.hidden);
    };
    if (!userMenuWired) {
      userMenuWired = true;
      document.addEventListener('pointerdown', (event) => {
        const dropdown = $('#userDropdown');
        if (!dropdown || dropdown.hidden) return;
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('#userMenu') || target?.closest('#userDropdown')) return;
        setUserMenuOpen(false);
      }, true);
      document.addEventListener('keydown', (event) => {
        const dropdown = $('#userDropdown');
        if (event.key !== 'Escape' || !dropdown || dropdown.hidden) return;
        event.preventDefault();
        event.stopPropagation();
        setUserMenuOpen(false);
      }, true);
    }
  }
  $$('[data-menu]').forEach((button) => {
    button.onclick = () => {
      const action = button.dataset.menu;
      setUserMenuOpen(false);
      if (action === 'settings' || action === 'about') nav(action);
      else void api.windowAction('quit').catch((error) => note(error.message));
    };
  });

  const community = $('#community');
  if (community) {
    community.onclick = (event) => {
      if (!settings.communityUrl) event.preventDefault();
    };
  }

  const historySearch = $('#historySearch');
  if (historySearch) {
    historySearch.oninput = () => {
      historyQuery = historySearch.value;
      const results = $('#historyResults');
      if (results) results.innerHTML = historyResults();
    };
  }

  const logFilter = $('#logFilter');
  if (logFilter) {
    logFilter.oninput = () => {
      logQuery = logFilter.value;
      clearTimeout(logFilterTimer);
      logFilterTimer = setTimeout(renderLogFilter, 120);
    };
  }

  const permissionMode = $('#permissionMode');
  if (permissionMode) {
    permissionMode.onchange = () => {
      const noteBox = $('#permissionModeNote');
      const selected = PERMISSION_MODES.find(([id]) => id === permissionMode.value);
      if (noteBox) noteBox.textContent = selected?.[2] || '';
    };
  }

  initializeModelCombos();
  updateProviderControls();
  updateFallbackControls();

  const chatProvider = $('#chatProvider');
  if (chatProvider) {
    chatProvider.onchange = () => {
      const provider = chatProvider.value;
      const config = settings.providers?.[provider] || {};
      const combo = $('[data-model-combo][data-model-kind="chat"]');
      if (combo) rememberComboValue(combo);
      if ($('#chatUrl')) $('#chatUrl').value = config.url || (provider === FREELLMAPI_PROVIDER ? 'http://127.0.0.1:31415/v1' : '');
      if ($('#chatKey')) $('#chatKey').value = '';
      if ($('#providerStatus')) $('#providerStatus').textContent = '';
      restoreComboModel('chat', provider);
      updateProviderControls();
      if (combo) void refreshComboModels(combo);
    };
  }

  const fallbackProvider = $('#fallbackProvider');
  if (fallbackProvider) {
    fallbackProvider.onchange = () => {
      const combo = $('[data-model-combo][data-model-kind="fallback"]');
      if (combo) rememberComboValue(combo);
      if ($('#fallbackKey')) $('#fallbackKey').value = '';
      restoreComboModel('fallback', fallbackProvider.value);
      updateFallbackControls();
    };
  }

  const ttsEngineSelect = $('#ttsEngine');
  if (ttsEngineSelect) {
    ttsEngineSelect.onchange = () => {
      updateTtsVoiceSelect();
      updateTtsEngineCards({ probe: ttsEngineSelect.value === 'omnivoice' });
      settingsDirty = activePage === 'dictation';
      // Re-render voice options if engine is changed
      const voiceSelect = $('#ttsVoice');
      if (voiceSelect) {
        voiceSelect.innerHTML = ttsVoiceOptions(settings.ttsVoice || 'af_heart');
      }
    };
    for (const card of $$('[data-tts-engine]')) {
      card.onclick = () => {
        if (ttsEngineSelect.value === card.dataset.ttsEngine) return;
        ttsEngineSelect.value = card.dataset.ttsEngine;
        ttsEngineSelect.dispatchEvent(new Event('change'));
      };
      card.onkeydown = (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        card.click();
      };
    }
    updateTtsEngineCards({ probe: ttsEngineSelect.value === 'omnivoice' });
  }

  const omniMode = $('#ttsOmniMode');
  if (omniMode) {
    omniMode.onchange = () => {
      updateOmniModePanels();
      settingsDirty = true;
    };
  }
  const omniTags = $('#ttsOmniInstructWrap');
  if (omniTags) {
    omniTags.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-omni-tag]');
      if (!chip) return;
      toggleOmniInstructTag(chip.dataset.omniTag);
    });
  }
  for (const id of ['ttsOmniInstruct', 'ttsOmniRefAudio', 'ttsOmniRefText', 'ttsOmniLanguage', 'ttsFallbackEngine']) {
    const field = $(`#${id}`);
    if (field) field.oninput = field.onchange = () => { settingsDirty = true; };
  }
  const omniBrowse = $('#ttsOmniBrowse');
  if (omniBrowse) omniBrowse.onclick = () => void chooseOmniReference();
  const omniClear = $('#ttsOmniClear');
  if (omniClear) {
    omniClear.onclick = () => {
      const input = $('#ttsOmniRefAudio');
      if (input) input.value = '';
      settingsDirty = true;
    };
  }
  const omniSetup = $('#omniSetup');
  if (omniSetup) omniSetup.onclick = () => void setupOmniVoice();
  const omniRefresh = $('#omniRefresh');
  if (omniRefresh) omniRefresh.onclick = () => void refreshOmniStatus();
  const omniCancel = $('#omniSetupCancel');
  if (omniCancel) {
    omniCancel.onclick = async () => {
      try { await api.omnivoiceCancelSetup(); } catch { /* the setup may already be done */ }
    };
  }
  updateOmniModePanels();
  updateOmniUi();

  const ttsSpeedSlider = $('#ttsSpeed');
  if (ttsSpeedSlider) {
    ttsSpeedSlider.oninput = () => {
      const label = $('#ttsSpeedVal');
      if (label) label.textContent = `${parseFloat(ttsSpeedSlider.value).toFixed(1)}×`;
    };
  }

  const ttsVolumeSlider = $('#ttsVolume');
  if (ttsVolumeSlider) {
    ttsVolumeSlider.oninput = () => {
      const label = $('#ttsVolumeVal');
      if (label) label.textContent = `${Math.round(parseFloat(ttsVolumeSlider.value) * 100)}%`;
    };
  }

  const notchScaleSlider = $('#notchScale');
  if (notchScaleSlider) {
    notchScaleSlider.oninput = () => {
      const label = $('#notchScaleVal');
      if (label) label.textContent = `${notchScaleSlider.value}%`;
    };
  }

  const notchOffsetSlider = $('#notchOffsetY');
  if (notchOffsetSlider) {
    notchOffsetSlider.oninput = () => {
      const label = $('#notchOffsetYVal');
      if (label) label.textContent = `${notchOffsetSlider.value}px`;
    };
  }

  const ttsPreview = $('#ttsPreview');
  if (ttsPreview) {
    ttsPreview.onclick = async () => {
      ttsPreview.disabled = true;
      const result = $('#ttsPreviewResult');
      if (result) result.textContent = 'Speaking…';
      try {
        // Save current slider values first so the test uses what's shown.
        const patch = {};
        if ($('#ttsEngine')) patch.ttsEngine = $('#ttsEngine').value;
        if ($('#ttsVoice')) patch.ttsVoice = $('#ttsVoice').value;
        if ($('#ttsSpeed')) patch.ttsSpeed = parseFloat($('#ttsSpeed').value);
        if ($('#ttsVolume')) patch.ttsVolume = parseFloat($('#ttsVolume').value);
        if ($('#ttsOmniMode')) patch.ttsOmniMode = $('#ttsOmniMode').value;
        if ($('#ttsOmniInstruct')) patch.ttsOmniInstruct = $('#ttsOmniInstruct').value;
        if ($('#ttsOmniRefAudio')) patch.ttsOmniRefAudio = $('#ttsOmniRefAudio').value;
        if ($('#ttsOmniRefText')) patch.ttsOmniRefText = $('#ttsOmniRefText').value;
        if ($('#ttsOmniLanguage')) patch.ttsOmniLanguage = $('#ttsOmniLanguage').value;
        if ($('#ttsFallbackEngine')) patch.ttsFallbackEngine = $('#ttsFallbackEngine').value;
        const saved = await api.saveSettings(patch);
        settings = { ...settings, ...saved };
        data.settings = settings;
        const res = await api.testVoice();
        if (result) result.textContent = res?.message || 'Done.';
      } catch (error) {
        if (result) result.textContent = error.message || 'Voice test failed.';
      } finally {
        ttsPreview.disabled = false;
      }
    };
  }

  const refreshMic = $('#refreshMic');
  if (refreshMic) refreshMic.onclick = () => void refreshMicrophones();
  const micTest = $('#micTest');
  if (micTest) micTest.onclick = () => void runMicTest();
  const chunkInput = $('#asrChunkSeconds');
  if (chunkInput) {
    const bounds = () => [Number(chunkInput.min) || 1, Number(chunkInput.max) || 120];
    const normalizeChunk = () => {
      const [min, max] = bounds();
      const raw = Number(chunkInput.value);
      const next = Number.isFinite(raw) && chunkInput.value !== ''
        ? Math.min(max, Math.max(min, Math.round(raw)))
        : Number(settings.asrChunkSeconds) || min;
      chunkInput.value = String(next);
      return next;
    };
    $$('.stepper-btn[data-stepper-step]').forEach((button) => {
      button.onclick = () => {
        const [min, max] = bounds();
        const raw = chunkInput.value === '' ? Number(settings.asrChunkSeconds) || min : Number(chunkInput.value);
        const base = Number.isFinite(raw) ? raw : min;
        const step = Number(button.dataset.stepperStep) || 0;
        chunkInput.value = String(Math.min(max, Math.max(min, Math.round(base + step))));
        chunkInput.dispatchEvent(new Event('input', { bubbles: true }));
        chunkInput.dispatchEvent(new Event('change', { bubbles: true }));
      };
    });
    chunkInput.onchange = normalizeChunk;
  }
  const performancePreset = $('#performancePreset');
  if (performancePreset) performancePreset.onchange = () => void chooseWhisperPreset(performancePreset.value);
  const asrEngine = $('#asrEngine');
  if (asrEngine) {
    asrEngine.onchange = () => {
      settingsDirty = true;
      updateAsrControls();
      updateWhisperProgress();
    };
  }
  const whisperSelect = $('#whisper');
  if (whisperSelect) whisperSelect.onchange = () => void chooseWhisperModel(whisperSelect.value);
  const refreshLogs = $('#refreshLogs');
  if (refreshLogs) {
    refreshLogs.onclick = async () => {
      try {
        const page = await api.readLogs({ limit: 500 });
        data.activationLogs = Array.isArray(page?.lines) ? page.lines : [];
        logsCursor = page?.nextBefore || '';
        logsHasMore = Boolean(page?.hasMore);
        logsTotal = Number(page?.total) || data.activationLogs.length;
        refreshPage('logs');
      } catch (error) {
        note(error.message);
      }
    };
  }
  const loadMoreLogs = $('#loadMoreLogs');
  if (loadMoreLogs) {
    loadMoreLogs.onclick = async () => {
      loadMoreLogs.disabled = true;
      try {
        const page = await api.readLogs({ limit: 500, before: logsCursor });
        const older = Array.isArray(page?.lines) ? page.lines : [];
        data.activationLogs = [...older, ...(data.activationLogs || [])];
        logsCursor = page?.nextBefore || logsCursor;
        logsHasMore = Boolean(page?.hasMore);
        logsTotal = Math.max(Number(page?.total) || 0, data.activationLogs.length);
        refreshPage('logs');
      } catch (error) {
        loadMoreLogs.disabled = false;
        note(error.message);
      }
    };
  }

  $$('[data-action]').forEach((button) => {
    button.onclick = () => handleAction(button.dataset.action, button);
  });
}

async function handleAction(action, button) {
  try {
    if (action === 'save-page') return await savePage();
    if (action === 'save-profile') return await saveProfile();
    if (action === 'update-check') {
      if (!updaterApi) return note('Updates are unavailable.');
      button.disabled = true;
      updaterStatus = await updaterApi.check();
      updateUpdaterUi();
      return;
    }
    if (action === 'update-download') {
      if (!updaterApi) return note('Updates are unavailable.');
      button.disabled = true;
      updaterStatus = await updaterApi.download();
      updateUpdaterUi();
      return;
    }
    if (action === 'update-install') {
      if (!updaterApi) return note('Updates are unavailable.');
      button.disabled = true;
      updaterStatus = await updaterApi.install();
      updateUpdaterUi();
      return;
    }
    if (action === 'reset-permissions') {
      if (!window.confirm('Reset saved permissions and return to Ask Every Time?')) return;
      const saved = await api.saveSettings({
        permissionMode: 'ask',
        permissionCustom: Object.fromEntries(PERMISSION_CATEGORIES.map(([id]) => [id, false]))
      });
      settings = { ...settings, ...saved };
      data.settings = settings;
      settingsDirty = false;
      note('Saved permissions were reset. Agent Mode will ask every time.');
      renderAll();
      return;
    }
    if (action === 'asr-check') {
      if (settingsDirty) return note('Save dictation settings before checking the optional speech engine.');
      button.disabled = true;
      try {
        const result = await api.asrModels();
        data.health = data.health || {};
        data.health.asr = result?.summary || data.health.asr;
        updateShell();
        note(result?.summary?.message || 'Speech engine status updated.');
      } catch (error) {
        note(error.message || 'Could not check the optional speech engine.');
      } finally {
        button.disabled = false;
        updateAsrControls();
      }
      return;
    }
    if (action === 'asr-load' || action === 'asr-download') {
      if (settingsDirty) return note('Save dictation settings before loading or downloading a speech model.');
      if (settings.asrEngine === 'whisper') return note('Whisper uses the bundled server. Choose an optional engine first.');
      button.disabled = true;
      try {
        const summary = action === 'asr-load'
          ? await api.asrLoad(settings.asrEngine)
          : await api.asrDownload(settings.asrEngine);
        data.health = data.health || {};
        data.health.asr = summary || data.health.asr;
        updateShell();
        note(summary?.message || (action === 'asr-load' ? 'Preparing the speech model.' : 'Starting the model download.'));
      } catch (error) {
        note(error.message || 'The optional speech engine action failed.');
      } finally {
        button.disabled = false;
        updateAsrControls();
      }
      return;
    }
    if (action === 'asr-cancel') {
      button.disabled = true;
      try {
        const summary = await api.asrCancel();
        data.health = data.health || {};
        data.health.asr = summary || data.health.asr;
        updateShell();
        note('Speech engine work canceled.');
      } catch (error) {
        note(error.message || 'Could not cancel the speech engine action.');
      } finally {
        button.disabled = false;
        updateAsrControls();
      }
      return;
    }
    if (action === 'asr-unload') {
      button.disabled = true;
      try {
        const summary = await api.asrUnload();
        data.health = data.health || {};
        data.health.asr = summary || data.health.asr;
        updateShell();
        note('Speech model unloaded.');
      } catch (error) {
        note(error.message || 'Could not unload the speech model.');
      } finally {
        button.disabled = false;
        updateAsrControls();
      }
      return;
    }
    if (action === 'whisper-switch') {
      const model = button.dataset.model || settings.whisperModel;
      button.disabled = true;
      await loadWhisperSelection(model);
      note(`Preparing ${whisperModelLabel(model)}.`);
      return;
    }
    if (action === 'whisper-retry') {
      const model = data.health?.whisper?.targetModel || settings.whisperModel;
      button.disabled = true;
      try {
        await loadWhisperSelection(model);
        note(`Retrying ${whisperModelLabel(model)}.`);
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (action === 'whisper-cancel') {
      button.disabled = true;
      try {
        const health = await api.cancelWhisperLoad();
        data.health = data.health || {};
        data.health.whisper = health;
        updateShell();
        note('Whisper model switch canceled.');
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (action === 'health') {
      button.disabled = true;
      data.health = await api.health();
      button.disabled = false;
      renderAll();
      note('Service status refreshed.');
      return;
    }
    if (action === 'clear-history') {
      if (!window.confirm('Clear all saved turns?')) return;
      await api.clearHistory();
      data.turns = [];
      note('History cleared.');
      refreshPage('history');
      return;
    }
    if (action === 'clear-all-data') {
      if (!window.confirm('Clear all saved turns, chat, memory, activity logs, and downloaded voice models? This cannot be undone.')) return;
      button.disabled = true;
      try {
        const result = await api.clearAllData();
        data.turns = [];
        data.memory = [];
        data.activationLogs = [];
        logsCursor = '';
        logsHasMore = false;
        data.health = { ...(data.health || {}), kokoro: { status: 'needs-consent', modelReady: false, voiceReady: false, hasConsent: false } };
        if (result?.failed?.length) {
          note(`Most data was cleared, but these items could not be removed: ${result.failed.join(', ')}.`);
        } else if (result?.logsCleared === false) {
          note('Data was cleared, but the activity log could not be reset.');
        } else {
          note('All local data cleared.');
        }
        refreshPage(activePage);
        updateShell();
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (action === 'refresh-apps') {
      button.disabled = true;
      data.apps = await api.refreshApps();
      button.disabled = false;
      note('App list refreshed.');
      refreshPage('apps');
      return;
    }
    if (action === 'ollama-download') {
      await api.openOllamaDownload();
      return;
    }
    if (action === 'ollama-pull') {
      const model = localOllamaModel();
      const panel = $('#ollamaPullProgress');
      if (panel) panel.hidden = false;
      button.disabled = true;
      updateOllamaProgress({ status: 'starting Ollama' });
      try {
        await api.pullOllamaModel();
        note(`${model} is ready.`);
        data.health = await api.health();
        updateShell();
        if (activePage === 'agent') refreshPage('agent');
      } catch (error) {
        updateOllamaProgress({ status: 'error', message: error.message || 'The model could not be pulled.' });
        note(error.message || 'The model could not be pulled.');
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (action === 'test-provider') {
      const provider = $('#chatProvider')?.value;
      const status = $('#providerStatus');
      if (!provider) return;
      const endpoint = endpointLabel($('#chatUrl')?.value.trim() || settings.providers?.[provider]?.url);
      button.disabled = true;
      if (status) status.textContent = 'Testing…';
      try {
        const result = await api.testProvider(provider, {
          url: $('#chatUrl')?.value.trim(),
          model: $('#chatModel')?.value.trim()
        }, $('#chatKey')?.value.trim());
        const message = friendlyError(result.message, 'The connection test failed.');
        if (status) status.textContent = message;
        if (result.connected || result.ok) {
          const combo = $('[data-model-combo][data-model-kind="chat"]');
          if (combo) {
            await refreshComboModels(combo, { force: true });
            const state = comboState(combo);
            if (status && state.error) {
              status.textContent = `${message} The model list did not load: ${state.error}`;
            }
          }
        }
      } catch (error) {
        const message = friendlyError(error, 'The connection test failed.');
        if (status) {
          status.textContent = endpoint && /^Could not reach the server/i.test(message)
            ? `Could not reach ${endpoint}. Check the base URL and that the service is running.`
            : message;
        }
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (action === 'refresh-models') {
      const combos = $$('[data-model-combo]').filter((combo) => comboProvider(combo) && comboProvider(combo) !== 'none');
      button.disabled = true;
      try {
        await Promise.all(combos.map((combo) => refreshComboModels(combo, { force: true })));
        const total = combos.reduce((sum, combo) => sum + comboState(combo).models.length, 0);
        note(`${total} model${total === 1 ? '' : 's'} found.`);
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (action === 'detect-provider') {
      const provider = $('#chatProvider')?.value;
      if (provider !== FREELLMAPI_PROVIDER) return;
      button.disabled = true;
      const status = $('#providerStatus');
      if (status) status.textContent = 'Detecting FreeLLMAPI…';
      try {
        const result = await api.detectProvider($('#chatKey')?.value.trim() || '');
        if ($('#chatUrl')) $('#chatUrl').value = result.url;
        if (status) status.textContent = `Detected FreeLLMAPI at ${result.url}`;
        const combo = $('[data-model-combo][data-model-kind="chat"]');
        if (combo) void refreshComboModels(combo, { force: true });
      } catch (error) {
        if (status) status.textContent = error.message || 'No FreeLLMAPI server was found.';
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (action === 'test-overlay') {
      await api.previewOverlay('listening', 'Overlay test from settings. Nothing is recording.');
      return;
    }
    if (action === 'play-sequence') {
      await playGallerySequence();
      return;
    }
    if (action === 'test-voice') {
      button.disabled = true;
      const result = await api.testVoice();
      button.disabled = false;
      note(result.message || 'Voice test finished.');
    }
    if (action === 'kokoro-download') {
      button.disabled = true;
      try {
        const result = await api.ttsDownload();
        if (result?.message) note(result.message);
      } catch (error) {
        note(error.message || 'Kokoro download failed.');
      } finally {
        button.disabled = false;
        // The progress events already update the card; re-read the files so a
        // missed event still lands on Not downloaded, Downloaded, or Error.
        applyKokoroHealth(await fetchKokoroHealth());
      }
    }
    if (action === 'kokoro-cancel') {
      button.disabled = true;
      try {
        await api.ttsCancelDownload();
      } catch (error) {
        note(error.message || 'Could not cancel download.');
      } finally {
        button.disabled = false;
      }
    }
  } catch (error) {
    button.disabled = false;
    note(error.message || 'That action failed.');
  }
}

async function runMicTest() {
  if (micTestRunning) return;
  micTestRunning = true;
  stopMicMonitor();
  const resultBox = $('#micTestResult');
  const button = $('#micTest');
  if (button) button.disabled = true;
  if (resultBox) resultBox.textContent = 'Recording 3 seconds…';
  try {
    const result = await api.testMicrophone();
    if (resultBox) resultBox.textContent = `Transcript: ${result.transcript || '(empty)'}`;
  } catch (error) {
    if (resultBox) resultBox.textContent = error.message || 'Microphone test failed.';
  } finally {
    micTestRunning = false;
    if (button) button.disabled = false;
    if (activePage === 'dictation') startMicMonitor();
  }
}

async function refreshHealth({ silent = true } = {}) {
  if (healthRefreshBusy) return;
  healthRefreshBusy = true;
  try {
    const health = await api.health();
    if (health && typeof health === 'object') {
      data.health = { ...data.health, ...health };
      updateShell();
    }
  } catch (error) {
    if (!silent) note(error.message || 'Could not refresh service status.');
  } finally {
    healthRefreshBusy = false;
  }
}

function startHealthRefresh() {
  if (healthRefreshTimer) clearInterval(healthRefreshTimer);
  healthRefreshTimer = setInterval(() => {
    if (document.hidden) return;
    void refreshHealth();
  }, 5000);
}

async function load() {
  try {
    data = await api.getState();
    if (updaterApi) {
      try {
        updaterStatus = await updaterApi.getStatus();
      } catch (error) {
        console.error('updater status failed', error);
      }
    }
    if (data.gallery) {
      data.turns = [
        { time: new Date().toISOString(), said: 'Summarize my meeting notes', did: 'A concise summary is ready.' },
        { time: new Date(Date.now() - 3600000).toISOString(), said: 'Write a short follow-up', did: 'Draft prepared for review.' },
        { time: new Date(Date.now() - 86400000).toISOString(), said: 'Open my documents', did: 'Opened Documents.' }
      ];
      data.apps = ['Calendar', 'Mail', 'Notes', 'Browser'];
      data.health = { ollama: { ok: true, message: 'Ready' }, whisper: { ok: true, message: 'Ready' } };
      data.memory = ['Prefers concise replies', 'Workday starts at 9:00'];
    }
    settings = data.settings || {};
    settings._microphones = [];
    data.activationLogs = Array.isArray(data.activationLogs) ? data.activationLogs : [];
    logsCursor = typeof data.logsCursor === 'string' ? data.logsCursor : '';
    logsHasMore = data.logsHasMore === true;
    logsTotal = Number(data.logsTotal) || data.activationLogs.length;
    // Initial Kokoro status request, bounded so the card cannot stay on
    // "Checking" if the IPC bridge never answers.
    data.health = { ...data.health, kokoro: await fetchKokoroHealth() };
    renderAll();
    const initial = location.hash.slice(1);
    nav(renderers[initial] ? initial : 'dashboard', true, 'replace');
    if (data.gallery) nav('dashboard', true, 'replace');
    void refreshHealth();
    startHealthRefresh();
  } catch (error) {
    console.error('dashboard load failed', error);
    note(error.message || 'Could not load the workspace.');
  }
}

api.onWindowState(({ maximized } = {}) => {
  document.body.classList.toggle('window-maximized', Boolean(maximized));
});

api.on('settings:refresh', (target) => {
  if (settingsDirty) {
    note('You have unsaved changes. Save or reload before refreshing settings.');
    return;
  }
  void load().then(() => {
    settingsDirty = false;
    if (target === 'settings') nav('settings', true);
  });
});
api.on('settings:updated', (next) => {
  if (!next || document.querySelector('.modal-shade')) return;
  settings = { ...settings, ...next };
  data.settings = settings;
  // Pause can also be toggled from the tray or the notch rail. Keep the
  // dashboard switch honest so the next click does not save stale state.
  const paused = $('#paused');
  if (paused) paused.checked = settings.paused === true;
  updateShell();
});
api.on('hotkey-status', (status) => {
  data.hotkey = status;
  if (activePage !== 'settings') return;
  // Every settings save rebroadcasts hotkey status. Keep field drafts instead
  // of letting this refresh overwrite edits the user has not saved yet.
  const fieldValues = captureFieldValues();
  refreshPage('settings');
  restoreFieldValues(fieldValues);
});
api.on('mode-status', ({ mode } = {}) => {
  if (!mode) return;
  settings.mode = mode;
  data.settings = settings;
  if (activePage === 'dashboard') refreshPage('dashboard');
});
api.on('provider-mode', ({ mode, provider } = {}) => {
  if (provider) settings.chatProvider = provider;
  if (mode) settings.activeMode = mode;
  if (provider && provider !== 'local') settings.lastCloudProvider = provider;
  updateShell();
});
api.on('ptt-state', ({ active } = {}) => {
  const talk = $('#talkNow');
  if (talk) talk.querySelector('span').textContent = active ? 'Stop' : 'Talk now';
});
api.on('log:entry', (entry) => {
  if (!entry) return;
  const line = `${entry.time} [${entry.level}] [${entry.step}]${entry.detail ? ` ${entry.detail}` : ''}`;
  data.activationLogs = [...(data.activationLogs || []), line].slice(-5000);
  logsTotal = Math.max(logsTotal + 1, (data.activationLogs || []).length);
  const log = $('#logsPage');
  if (!log) return;
  const hidden = logQuery.trim() && !line.toLowerCase().includes(logQuery.trim().toLowerCase());
  if (!hidden) {
    log.hidden = false;
    const next = log.textContent ? `${log.textContent}\n${line}` : line;
    log.textContent = next.split('\n').slice(-5000).join('\n');
    const empty = $('#logsEmpty');
    if (empty) empty.hidden = true;
  }
  const summary = $('#logsSummary');
  if (summary) summary.textContent = logsSummary(filteredLogLines().length);
});
api.on('audio-level', ({ peak = 0 } = {}) => {
  const meter = $('#settingsMicLevel');
  if (meter) meter.style.width = `${Math.min(100, Math.max(0, peak) * 800)}%`;
});
api.on('microphone:test-progress', (text) => {
  const result = $('#micTestResult');
  if (result) result.textContent = String(text || '');
});
api.on('microphone:test-result', (result) => {
  const box = $('#micTestResult');
  if (box) box.textContent = `Transcript: ${result?.transcript || '(empty)'}`;
});
api.on('microphone:test-error', (message) => {
  const box = $('#micTestResult');
  if (box) box.textContent = String(message || 'Microphone test failed.');
});
api.on('history:updated', (turns) => {
  data.turns = Array.isArray(turns) ? turns : [];
  if (activePage === 'history') {
    const results = $('#historyResults');
    if (results) results.innerHTML = historyResults();
  }
  if (activePage === 'insights') refreshPage('insights');
});
api.on('memory-updated', (memory) => {
  data.memory = Array.isArray(memory) ? memory : [];
});
api.on('health:updated', (health) => {
  if (!health || typeof health !== 'object') return;
  data.health = { ...data.health, ...health };
  updateShell();
});
api.on('ollama:pull-progress', (progress) => {
  updateOllamaProgress(progress || {});
});
updaterApi?.onStatus((status) => {
  if (!status) return;
  updaterStatus = status;
  updateUpdaterUi();
});

api.on('tts:play-audio', (buffer) => {
  window.ttsPlayer?.play(new Uint8Array(buffer));
});

api.on('tts:stop-audio', () => {
  window.ttsPlayer?.stop();
});

api.on('tts:notice', (notice) => {
  if (notice?.message) showTtsNotice(notice.message, notice.level === 'warn' ? 'warn' : 'good');
});

api.on('omnivoice:status-updated', (status) => {
  if (!status || typeof status !== 'object') return;
  omniState.status = { ...(omniState.status || {}), ...status };
  updateOmniUi();
});

api.on('omnivoice:setup-progress', (payload) => {
  const line = typeof payload === 'string' ? payload : payload?.line;
  if (!line) return;
  omniState.log = `${omniState.log ? `${omniState.log}\n` : ''}${line}`.split('\n').slice(-14).join('\n');
  if (omniState.status) omniState.status.setupRunning = true;
  updateOmniUi();
  const log = document.getElementById('omniSetupLog');
  if (log) log.scrollTop = log.scrollHeight;
});

api.on('tts:health-updated', (health) => {
  if (!isKokoroModelHealth(health)) return;
  applyKokoroHealth(health);
});

window.addEventListener('popstate', () => {
  const page = location.hash.slice(1);
  const next = renderers[page] ? page : 'dashboard';
  if (next === activePage) return;
  nav(next, false, 'none');
});
window.addEventListener('hashchange', () => {
  const page = location.hash.slice(1);
  if (renderers[page] && page !== activePage) nav(page, false, 'none');
});
window.addEventListener('beforeunload', () => {
  stopMicMonitor();
  if (healthRefreshTimer) {
    clearInterval(healthRefreshTimer);
    healthRefreshTimer = null;
  }
  if (data.gallery) {
    gallerySequenceToken += 1;
    void api.setOverlayOptions({ slowMotion: false }).catch(() => {});
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopMicMonitor();
  } else {
    if (activePage === 'dictation') startMicMonitor();
    void refreshHealth();
  }
});

function markSettingsDirty(event) {
  if (!['agent', 'dictation', 'settings'].includes(activePage)) return;
  const target = event.target;
  if (!(target instanceof Element) || target.closest('.toggle')) return;
  settingsDirty = true;
}

document.addEventListener('input', markSettingsDirty, true);
document.addEventListener('change', markSettingsDirty, true);

window.addEventListener('error', (event) => {
  console.error('dashboard error', event.error || event.message || 'unknown error');
});
window.addEventListener('unhandledrejection', (event) => {
  console.error('dashboard unhandled rejection', event.reason || 'unknown rejection');
});

(function restoreSidebarMode() {
  try {
    if (localStorage.getItem('voxa.sidebarCompact') !== '1') return;
    document.body.classList.add('sidebar-compact');
    const toggle = $('#sidebarToggle');
    if (toggle) {
      toggle.setAttribute('aria-pressed', 'true');
      toggle.setAttribute('title', 'Expand sidebar');
    }
  } catch { /* storage unavailable — default expanded sidebar */ }
})();

void load();
