'use strict';

const path = require('node:path');
const { BrowserWindow, screen } = require('electron');
const { LIMITS, NOTCH_OPTIONS, NOTCH_SCALE_RANGE, NOTCH_OFFSET_RANGE } = require('./constants.cjs');

const WINDOW_WIDTH = 720;
// Tall enough for the expanded stack (128px head band + up to 400px card + shadow) to fit unclipped.
const WINDOW_HEIGHT = 640;
// The pill floats 10px below the top edge (overlay-stage padding); the rest keeps
// the bottom shadow clear of the window edge and feeds the renderer's fit clamp.
const STAGE_TOP_GAP = 10;
const STAGE_BOTTOM_CLEAR = 6;

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function normalizeAppearance(input, fallback) {
  const next = { ...fallback };
  if (!input || typeof input !== 'object') return next;
  for (const [key, options] of Object.entries(NOTCH_OPTIONS)) {
    if (typeof input[key] === 'string' && options.includes(input[key])) next[key] = input[key];
  }
  const scale = Number(input.notchScale);
  if (Number.isFinite(scale)) next.notchScale = clamp(Math.round(scale), NOTCH_SCALE_RANGE[0], NOTCH_SCALE_RANGE[1]);
  const offset = Number(input.notchOffsetY);
  if (Number.isFinite(offset)) next.notchOffsetY = clamp(Math.round(offset), NOTCH_OFFSET_RANGE[0], NOTCH_OFFSET_RANGE[1]);
  if (typeof input.companionFollow === 'boolean') next.companionFollow = input.companionFollow;
  for (const key of ['notchFx', 'companionAffection', 'mediaEqualizer', 'mediaArt', 'mediaTint']) {
    if (typeof input[key] === 'boolean') next[key] = input[key];
  }
  for (const key of ['mediaInclude', 'mediaIgnore']) {
    if (typeof input[key] === 'string') next[key] = input[key].slice(0, 300);
  }
  return next;
}

const APPEARANCE_DEFAULTS = {
  notchSize: 'auto',
  notchScale: 100,
  notchPosition: 'center',
  notchOffsetY: 0,
  notchBehavior: 'auto',
  notchCast: 'bob',
  notchPalette: 'auto',
  notchMotion: 'on',
  companionFollow: true,
  notchFx: true,
  companionAffection: true,
  mediaEqualizer: true,
  mediaArt: true,
  mediaTint: true,
  mediaInclude: '',
  mediaIgnore: ''
};

function createOverlay({ log }) {
  let window = null;
  let loaded = false;
  let state = {
    visible: false,
    mode: 'agent',
    status: 'idle',
    message: '',
    streaming: false,
    speaking: false,
    companionEnabled: true,
    style: 'island',
    ...APPEARANCE_DEFAULTS,
    panel: null,
    slowMotion: false,
    dismiss: null,
    chatOpen: false,
    chatStreaming: false,
    chatPreview: false,
    notifications: [],
    feedPreview: false,
    download: null,
    previewSize: null,
    previewPill: null,
    expand: 'auto',
    stageMax: 0
  };
  let hideTimer = null;
  let showFallback = null;
  let width = WINDOW_WIDTH;
  let height = WINDOW_HEIGHT;
  let panelRestoreHidden = false;

  function targetDisplay() {
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  }

  function boundsFor() {
    const display = targetDisplay();
    const area = display.workArea;
    const nextWidth = Math.min(WINDOW_WIDTH, Math.max(320, area.width));
    const nextHeight = Math.min(WINDOW_HEIGHT, Math.max(96, area.height));
    width = nextWidth;
    height = nextHeight;
    const panelOpen = Boolean(state.panel);
    let x = Math.round(area.x + (area.width - nextWidth) / 2);
    if (!panelOpen && state.notchPosition === 'left') x = Math.round(area.x);
    if (!panelOpen && state.notchPosition === 'right') x = Math.round(area.x + area.width - nextWidth);
    const offset = panelOpen ? 0 : clamp(Number(state.notchOffsetY) || 0, 0, Math.max(0, area.height - nextHeight));
    return {
      width: nextWidth,
      height: nextHeight,
      x,
      y: Math.round(area.y + offset)
    };
  }

  // Usable stage height for this display: the renderer clamps the expanded card
  // to it so the pill and its shadow always stay inside the window and work area.
  function stageMaxFor(bounds) {
    return Math.max(160, Math.round(bounds.height) - STAGE_TOP_GAP - STAGE_BOTTOM_CLEAR);
  }

  // Windows fractional DPI scales can round setBounds() readback up by a pixel
  // (720x640 at 110% comes back as 721x640). Compensate against the readback so
  // the window honours the 720x640 cap the self-test and display clamp expect.
  function setBoundsExact(target) {
    if (!window || window.isDestroyed()) return;
    let request = { ...target };
    for (let pass = 0; pass < 4; pass += 1) {
      window.setBounds(request, false);
      const got = window.getBounds();
      if (got.x === target.x && got.y === target.y && got.width === target.width && got.height === target.height) return;
      request = {
        x: request.x - (got.x - target.x),
        y: request.y - (got.y - target.y),
        width: Math.max(1, request.width - (got.width - target.width)),
        height: Math.max(1, request.height - (got.height - target.height))
      };
    }
  }

  function applyBounds() {
    if (!window || window.isDestroyed()) return;
    const bounds = boundsFor();
    const nextStageMax = stageMaxFor(bounds);
    if (state.stageMax !== nextStageMax) {
      state = { ...state, stageMax: nextStageMax };
      sendState();
    }
    setBoundsExact(bounds);
    // A moved/resized window changes every cursor's relative position.
    lastCursorKey = '';
  }

  // Windows drops the very first mousedown after a hide→show cycle (proven by
  // real-input tests on 2026-10-25: the down never reaches the browser process
  // while a synthetic compat mouseup still arrives). Touching the bounds by one
  // pixel right after the show cycle re-registers the window with the input
  // pipeline so the first click lands; the immediate second setBounds restores
  // the exact original rect, so layout and visuals do not change.
  function nudgeWindowForFirstClick() {
    if (!window || window.isDestroyed()) return;
    try {
      const real = window.getBounds();
      // Touch inward so the transient rect never exceeds the 720x640 cap the
      // self-test and display clamp contract rely on.
      setBoundsExact({ ...real, width: Math.max(1, real.width - 1) });
      setBoundsExact(real);
    } catch {
      // A destroyed window cannot be nudged; show() guards elsewhere.
    }
  }

  function create() {
    if (window && !window.isDestroyed()) return window;
    const bounds = boundsFor();
    state = { ...state, stageMax: stageMaxFor(bounds) };
    window = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      thickFrame: false,
      title: 'Voxa',
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false
      }
    });
    window.setAlwaysOnTop(true, 'screen-saver');
    window.setMenuBarVisibility(false);
    window.setIgnoreMouseEvents(true, { forward: true });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.webContents.on('did-finish-load', () => {
      loaded = true;
      window?.webContents.send('overlay:state', state);
    });
    window.webContents.on('render-process-gone', (_event, details) => {
      log?.error('overlay', `Renderer exited: ${details.reason}`);
      const crashed = window;
      window = null;
      loaded = false;
      if (crashed && !crashed.isDestroyed()) crashed.destroy();
    });
    window.on('closed', () => {
      window = null;
      loaded = false;
      clearTimeout(hideTimer);
      clearTimeout(showFallback);
      stopCursorFeed();
    });
    window.loadFile(path.join(__dirname, '..', 'renderer', 'overlay.html')).catch((error) => {
      log?.error('overlay', `Could not load overlay: ${error.message}`);
    });
    return window;
  }

  function sendState() {
    if (!window || window.isDestroyed() || !loaded) return;
    try {
      window.webContents.send('overlay:state', state);
    } catch (error) {
      log?.warn('overlay', `Could not update overlay: ${error.message}`);
    }
    // Any state change can repaint/reshape the pill under a resting pointer.
    // Flush the cursor dedupe so the next tick still updates hover/dismiss.
    lastCursorKey = '';
  }

  // A collapse applies to the activity the user was looking at; a fresh status
  // shows its natural size again. Pinned expansion persists across statuses.
  function normalizeExpand(patch) {
    if (state.expand !== 'collapsed' || !patch || patch.expand) return patch;
    if (!patch.status || patch.status === state.status) return patch;
    return { ...patch, expand: 'auto' };
  }

  function setState(patch) {
    state = { ...state, ...normalizeExpand(normalizeDownloadPatch(patch)) };
    sendState();
    refreshCursorFeed();
    return { ...state };
  }

  function show(patch = {}) {
    clearTimeout(hideTimer);
    clearTimeout(showFallback);
    hideTimer = null;
    showFallback = null;
    if (state.panel && patch?.status && patch.status !== 'idle') {
      state = { ...state, panel: null };
      panelRestoreHidden = false;
      setKeyboardFocus(false);
    }
    create();
    applyBounds();
    if (!(patch.status === 'chat' && patch.chatOpen && !patch.chatPreview)) setKeyboardFocus(false);
    // Preview overrides are per-show; a real show that does not carry them
    // must not inherit a stale sample size or pill from the last preview.
    if (!('previewSize' in patch) && state.previewSize) state = { ...state, previewSize: null };
    if (!('previewPill' in patch) && state.previewPill) state = { ...state, previewPill: null };
    state = { ...state, ...normalizeExpand(normalizeDownloadPatch(patch)), visible: true, dismiss: null };
    if (window && !window.isDestroyed()) {
      // Shape-based hit testing: visible overlays stay input-accepting and the
      // window region decides what is clickable; only hidden overlays use the
      // click-through flag. The renderer reports the pill rect via hitRect().
      window.setIgnoreMouseEvents(false);
      const wasHidden = !window.isVisible();
      sendState();
      if (wasHidden) {
        window.showInactive();
        // Fallback region for the interval before the renderer's first rect
        // (compact resting pill). Only on a true hidden→shown cycle: an
        // already-visible window keeps its live region, otherwise a redundant
        // show() would clobber a working shape until the next size change.
        resetHitShape();
        // Windows drops the first click after this hide→show cycle; the
        // one-pixel bounds nudge re-registers the input pipeline without a
        // relayout (see nudgeWindowForFirstClick).
        nudgeWindowForFirstClick();
      } else {
        window.moveTop();
      }
      window.setAlwaysOnTop(true, 'screen-saver');
      startCursorFeed();
    }
    clearTimeout(showFallback);
    showFallback = setTimeout(() => {
      if (!window || window.isDestroyed() || !state.visible || window.isVisible()) return;
      log?.warn('overlay', 'Overlay did not become visible; retrying.');
      window.showInactive();
      window.moveTop();
      nudgeWindowForFirstClick();
    }, LIMITS.OVERLAY_SHOW_TIMEOUT_MS);
    return { ...state };
  }

  function finishHide() {
    clearTimeout(hideTimer);
    hideTimer = null;
    if (!window || window.isDestroyed() || state.visible) return;
    window.hide();
    stopCursorFeed();
  }

  function hide(afterMs = LIMITS.OVERLAY_EXIT_FALLBACK_MS) {
    clearTimeout(hideTimer);
    clearTimeout(showFallback);
    showFallback = null;
    setKeyboardFocus(false);
    panelRestoreHidden = false;
    state = {
      ...state,
      visible: false,
      dismiss: null,
      speaking: false,
      chatOpen: false,
      chatStreaming: false,
      chatPreview: false,
      panel: null,
      previewSize: null,
      previewPill: null,
      expand: 'auto'
    };
    sendState();
    if (!window || window.isDestroyed()) return;
    window.setIgnoreMouseEvents(true, { forward: true });
    hideTimer = setTimeout(finishHide, Math.max(0, afterMs));
  }

  function acknowledgeHide() {
    if (!state.visible) finishHide();
  }

  function hideNow() {
    clearTimeout(hideTimer);
    clearTimeout(showFallback);
    hideTimer = null;
    showFallback = null;
    setKeyboardFocus(false);
    panelRestoreHidden = false;
    state = {
      ...state,
      visible: false,
      dismiss: null,
      speaking: false,
      chatOpen: false,
      chatStreaming: false,
      chatPreview: false,
      panel: null,
      previewSize: null,
      previewPill: null,
      expand: 'auto'
    };
    sendState();
    if (window && !window.isDestroyed()) {
      window.setIgnoreMouseEvents(true, { forward: true });
      window.hide();
      stopCursorFeed();
    }
  }

  function resize() {
    // The overlay window is intentionally fixed-size; the pill morphs inside it.
  }

  function setStyle(style) {
    const next = style === 'notch' ? 'notch' : 'island';
    if (state.style === next) return;
    state = { ...state, style: next };
    sendState();
  }

  function currentAppearance() {
    return {
      notchSize: state.notchSize,
      notchScale: state.notchScale,
      notchPosition: state.notchPosition,
      notchOffsetY: state.notchOffsetY,
      notchBehavior: state.notchBehavior,
      notchCast: state.notchCast,
      notchPalette: state.notchPalette,
      notchMotion: state.notchMotion,
      companionFollow: state.companionFollow,
      notchFx: state.notchFx,
      companionAffection: state.companionAffection,
      mediaEqualizer: state.mediaEqualizer,
      mediaArt: state.mediaArt,
      mediaTint: state.mediaTint,
      mediaInclude: state.mediaInclude,
      mediaIgnore: state.mediaIgnore
    };
  }

  function setAppearance(input) {
    const next = normalizeAppearance(input, currentAppearance());
    const changed = Object.keys(next).some((key) => state[key] !== next[key]);
    if (!changed) return { ...state };
    state = { ...state, ...next };
    applyBounds();
    sendState();
    return { ...state };
  }

  function setPanel(panel) {
    const next = ['settings', 'alerts', 'media'].includes(panel) ? panel : null;
    if (state.panel === next) return { ...state };
    clearTimeout(hideTimer);
    hideTimer = null;
    if (next && !state.visible) {
      panelRestoreHidden = true;
      show({
        status: 'idle',
        message: '',
        approval: null,
        canCopy: false,
        streaming: false,
        speaking: false,
        chatOpen: false,
        chatPreview: false
      });
    }
    state = { ...state, panel: next };
    if (next) setKeyboardFocus(true);
    else setKeyboardFocus(false);
    applyBounds();
    sendState();
    if (!next && panelRestoreHidden) {
      panelRestoreHidden = false;
      hide(0);
    }
    return { ...state };
  }

  function setPreviewOptions(options = {}) {
    const slowMotion = Boolean(options.slowMotion);
    if (state.slowMotion === slowMotion) return;
    state = { ...state, slowMotion };
    sendState();
  }

  function setExpand(mode = 'auto') {
    const next = mode === 'pinned' || mode === 'collapsed' ? mode : 'auto';
    if (state.expand === next) return;
    state = { ...state, expand: next };
    sendState();
  }

  function setDismiss(dismiss = null) {
    state = { ...state, dismiss: dismiss ? { ...dismiss } : null };
    sendState();
  }

  /* Notification feed (Phase B): items ride overlay:state. Main owns the list;
     this only normalizes, caps, and repaints. Real producers arrive in later
     phases — the feed is Voxa-internal events, never Windows-notifications. */
  const MAX_NOTIFICATIONS = 12;
  const NOTIFICATION_KINDS = ['turn', 'download', 'media', 'system', 'error', 'approval'];
  function normalizeNotifications(list) {
    if (!Array.isArray(list)) return [];
    const items = [];
    for (const item of list.slice(0, MAX_NOTIFICATIONS)) {
      if (!item || typeof item !== 'object') continue;
      const title = String(item.title || '').trim().slice(0, 120);
      if (!title) continue;
      items.push({
        id: String(item.id || `feed-${items.length}`).trim().slice(0, 80) || `feed-${items.length}`,
        title,
        body: String(item.body || '').slice(0, 400),
        ts: Number(item.ts) || Date.now(),
        kind: NOTIFICATION_KINDS.includes(item.kind) ? item.kind : 'system',
        tone: item.tone === 'highlight' ? 'highlight' : 'neutral'
      });
    }
    return items;
  }

  /* Download live activity (Phase H): main owns real producer progress. This
     keeps only what the pill can honestly display — phase, a short label, and
     the server-reported percent — and drops byte churn (it updates every poll
     tick) so the renderer repaints only on real percent/phase changes. */
  const DOWNLOAD_PHASES = ['starting', 'downloading', 'loading'];
  function normalizeDownload(payload) {
    if (!payload || typeof payload !== 'object') return null;
    if (!DOWNLOAD_PHASES.includes(payload.phase) || !String(payload.label || '').trim()) return null;
    // Number(null) is 0 — "no percent" must survive as null, never surface as
    // a fabricated 0%. Only a genuinely reported finite number is kept.
    const value = payload.percent == null ? null : Number(payload.percent);
    return {
      phase: payload.phase,
      label: String(payload.label).trim().slice(0, 60),
      percent: value == null || !Number.isFinite(value) ? null
        : Math.max(0, Math.min(100, Math.round(value)))
    };
  }
  function normalizeDownloadPatch(patch) {
    if (!patch || patch.download === undefined) return patch;
    return { ...patch, download: normalizeDownload(patch.download) };
  }
  function setDownload(download) {
    const next = normalizeDownload(download);
    const current = state.download;
    if (!next && !current) return { ...state };
    if (next && current && next.phase === current.phase && next.label === current.label
      && next.percent === current.percent) return { ...state };
    state = { ...state, download: next };
    sendState();
    return { ...state };
  }

  function setNotifications(items, feedPreview) {
    const next = normalizeNotifications(items);
    state = {
      ...state,
      notifications: next,
      feedPreview: feedPreview === undefined ? state.feedPreview : Boolean(feedPreview)
    };
    sendState();
    return { ...state };
  }

  function dismissNotification(id) {
    const target = String(id || '').trim();
    if (!target) return { ...state };
    const next = state.notifications.filter((item) => item.id !== target);
    if (next.length === state.notifications.length) return { ...state };
    state = { ...state, notifications: next };
    sendState();
    return { ...state };
  }

  /* Shape-based hit testing: while the pill is visible the window itself stays
     input-accepting and the click target is the window region — the pill band
     (+ halo) reported by the renderer. Clicks outside the region pass to
     whatever is under the island; a hidden overlay goes back to plain
     click-through like before. The renderer re-sends the rect around every size
     change; this default covers the resting pill until the first one lands
     (otherwise the whole fixed window would intercept clicks on its way up). */
  function defaultHitShape() {
    if (!window || window.isDestroyed()) return null;
    const bounds = window.getBounds();
    if (!bounds.width || !bounds.height) return null;
    const pad = 6;
    if (state.panel) {
      const sheetWidth = Math.min(680, bounds.width - 24);
      const sheetHeight = Math.min(600, bounds.height - 24);
      return {
        x: clamp(Math.round((bounds.width - sheetWidth) / 2), 0, bounds.width - 1),
        y: 12,
        width: clamp(sheetWidth, 1, bounds.width),
        height: clamp(sheetHeight, 1, bounds.height - 12)
      };
    }
    const pillWidth = 208;
    const pillHeight = 88;
    let x = clamp(Math.round((bounds.width - pillWidth) / 2) - pad, 0, bounds.width - 1);
    if (state.notchPosition === 'left') x = 0;
    if (state.notchPosition === 'right') x = clamp(bounds.width - pillWidth - pad, 0, bounds.width - 1);
    const y = clamp(STAGE_TOP_GAP - pad, 0, bounds.height - 1);
    return {
      x,
      y,
      width: clamp(pillWidth + pad * 2, 1, bounds.width - x),
      height: clamp(pillHeight + pad * 2, 1, bounds.height - y)
    };
  }

  function applyHitShape(rects) {
    try {
      window.setShape(Array.isArray(rects) && rects.length ? rects : []);
    } catch (error) {
      log?.warn('overlay', `Could not shape overlay: ${error.message}`);
    }
  }

  function resetHitShape() {
    if (!window || window.isDestroyed() || !state.visible) return;
    const fallback = defaultHitShape();
    if (fallback) applyHitShape([fallback]);
  }

  function setHitRect(input) {
    if (!window || window.isDestroyed()) return;
    if (!state.visible || !window.isVisible()) return;
    const bounds = window.getBounds();
    const source = Array.isArray(input) ? input
      : Array.isArray(input?.rects) ? input.rects
        : input && typeof input === 'object' ? [input] : [];
    const rects = [];
    for (const item of source.slice(0, 24)) {
      if (!item || typeof item !== 'object') continue;
      const x = clamp(Math.round(Number(item.x)), 0, bounds.width - 1);
      const y = clamp(Math.round(Number(item.y)), 0, bounds.height - 1);
      const shapeWidth = clamp(Math.round(Number(item.width)), 1, bounds.width - x);
      const shapeHeight = clamp(Math.round(Number(item.height)), 1, bounds.height - y);
      if (![x, y, shapeWidth, shapeHeight].every((value) => Number.isFinite(value))) continue;
      rects.push({ x, y, width: shapeWidth, height: shapeHeight });
    }
    applyHitShape(rects);
    // The hover target follows this shape; let a resting cursor re-evaluate.
    lastCursorKey = '';
  }

  function setInteractive(interactive) {
    if (!window || window.isDestroyed()) return;
    // Stale renderer hover requests must no longer punch click-through holes
    // under a live pill (a visible overlay keeps native input for its shape).
    // When the overlay is hidden this behaves exactly like before.
    if (state.visible) return;
    window.setIgnoreMouseEvents(!interactive, { forward: true });
  }

  function setKeyboardFocus(active) {
    if (!window || window.isDestroyed()) return;
    if (active) {
      window.setFocusable(true);
      window.show();
      window.moveTop();
      window.focus();
      return;
    }
    if (!window.isFocusable()) return;
    try {
      window.blur();
    } catch {
      // The window may already be closing.
    }
    window.setFocusable(false);
  }

  function audioLevel(peak, bins) {
    if (!window || window.isDestroyed() || !loaded) return;
    const payload = { peak: clamp(Number(peak) || 0, 0, 1) };
    if (Array.isArray(bins) && bins.length) {
      payload.bins = bins.slice(0, 16).map((value) => clamp(Number(value) || 0, 0, 1));
    }
    try {
      window.webContents.send('overlay:audio-level', payload);
    } catch {
      // A closing window is not an error worth logging at audio-frame rates.
    }
  }

  // Real TTS playback level from the analyser tap in tts-player.js (dashboard or
  // recorder window). The overlay uses it only to modulate the companion.
  function speechLevel(level) {
    if (!window || window.isDestroyed() || !loaded) return;
    try {
      window.webContents.send('overlay:speech-level', { level: clamp(Number(level) || 0, 0, 1) });
    } catch {
      // Audio-frame rate: transient races are not worth logging.
    }
  }

  // Ambient eye-tracking feed: forwards the cursor to the overlay as
  // window-relative DIP coordinates, only while the pill is visible. The active
  // gaze rate runs only while listening; every other state polls at half rate
  // so a resting island costs less. Skips sends while hidden and stops entirely
  // when the window hides or closes.
  const CURSOR_LISTENING_MS = 33;
  const CURSOR_IDLE_MS = 66;
  let cursorTimer = null;
  let cursorTimerMs = 0;
  let lastCursorKey = '';

  function cursorIntervalMs() {
    return state.status === 'listening' ? CURSOR_LISTENING_MS : CURSOR_IDLE_MS;
  }

  function pollCursor() {
    if (!window || window.isDestroyed()) { stopCursorFeed(); return; }
    if (!state.visible || !window.isVisible()) return;
    try {
      const point = screen.getCursorScreenPoint();
      const bounds = window.getBounds();
      const x = Math.round(point.x - bounds.x);
      const y = Math.round(point.y - bounds.y);
      // A stationary cursor needs no repaint. Any state/shape/window change
      // clears the key so hover and dismiss pause still re-evaluate promptly
      // when the pill moves under a resting pointer.
      const key = `${x},${y}`;
      if (key === lastCursorKey) return;
      lastCursorKey = key;
      window.webContents.send('overlay:cursor', { x, y });
    } catch {
      // Frame-rate polling: never log transient races.
    }
  }

  function refreshCursorFeed() {
    if (!cursorTimer) return;
    const next = cursorIntervalMs();
    if (next === cursorTimerMs) return;
    clearInterval(cursorTimer);
    cursorTimerMs = next;
    cursorTimer = setInterval(pollCursor, next);
  }

  function startCursorFeed() {
    lastCursorKey = '';
    const next = cursorIntervalMs();
    if (cursorTimer && cursorTimerMs === next) return;
    clearInterval(cursorTimer);
    cursorTimerMs = next;
    cursorTimer = setInterval(pollCursor, next);
  }
  function stopCursorFeed() {
    clearInterval(cursorTimer);
    cursorTimer = null;
    cursorTimerMs = 0;
    lastCursorKey = '';
  }

  function reposition() {
    applyBounds();
  }

  function destroy() {
    clearTimeout(hideTimer);
    clearTimeout(showFallback);
    if (window && !window.isDestroyed()) window.destroy();
    window = null;
    loaded = false;
  }

  function getWindow() {
    return window;
  }

  return {
    create,
    show,
    hide,
    hideNow,
    setState,
    resize,
    setStyle,
    setAppearance,
    setPanel,
    setPreviewOptions,
    setExpand,
    setDismiss,
    setNotifications,
    dismissNotification,
    setDownload,
    setInteractive,
    setHitRect,
    setKeyboardFocus,
    acknowledgeHide,
    audioLevel,
    speechLevel,
    reposition,
    destroy,
    getWindow,
    state: () => ({ ...state }),
    size: () => ({ width, height })
  };
}

module.exports = { createOverlay };
