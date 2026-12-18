'use strict';

const { LIMITS } = require('./constants.cjs');

const BROWSER_PARTITION = 'persist:voxa-browser';
const BROWSER_TOOL_NAMES = Object.freeze([
  'browser_open',
  'browser_read',
  'browser_click',
  'browser_type',
  'browser_press',
  'browser_scroll',
  'browser_history',
  'browser_close'
]);
const BROWSER_TOOL_SET = new Set(BROWSER_TOOL_NAMES);
const PRESS_KEYS = Object.freeze({
  enter: 'Return',
  return: 'Return',
  tab: 'Tab',
  escape: 'Escape',
  esc: 'Escape',
  backspace: 'Backspace',
  delete: 'Delete',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  home: 'Home',
  end: 'End',
  space: 'Space'
});
const MAX_URL_CHARS = 2000;

function isBrowserToolName(name) {
  return typeof name === 'string' && BROWSER_TOOL_SET.has(name);
}

function isLoopbackHost(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
}

function normalizeBrowserUrl(value) {
  let text = String(value || '').trim();
  if (!text) throw new Error('URL is empty.');
  if (text.length > MAX_URL_CHARS) throw new Error('URL is too long.');
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `https://${text}`;
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error('URL is not valid.');
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname))) {
    throw new Error('Only https URLs can be opened (http is allowed for localhost only).');
  }
  if (parsed.username || parsed.password) throw new Error('Links with embedded credentials are not allowed.');
  return parsed.href;
}

function googleSearchUrl(query) {
  const text = String(query || '').trim();
  if (!text || text.length > 500) throw new Error('Search text must be between 1 and 500 characters.');
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`;
}

function toolDefinitions() {
  return [
    {
      type: 'function',
      function: {
        name: 'browser_open',
        description: "Open an address in Voxa's own browser window (a separate browser profile, not the user's browser). Returns the page title, interactive elements with refs, and visible text.",
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            url: { type: 'string', description: 'HTTPS address to open. http is allowed only for localhost.' }
          },
          required: ['url']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'browser_read',
        description: "Read the page currently open in Voxa's browser. Returns fresh element refs (e1, e2, ...) and visible text. Call again after the page changes.",
        parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] }
      }
    },
    {
      type: 'function',
      function: {
        name: 'browser_click',
        description: "Click an element in Voxa's browser by its ref from the latest browser_read, then return the updated page.",
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ref: { type: 'string', description: 'Element ref from the latest browser_read, such as e4.' }
          },
          required: ['ref']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'browser_type',
        description: "Fill a text field or text area in Voxa's browser by its ref. Set submit to true to press Enter or submit the field's form afterward.",
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ref: { type: 'string', description: 'Text field ref from the latest browser_read, such as e2.' },
            text: { type: 'string', description: 'Text to put in the field. Replaces its current value.' },
            submit: { type: 'boolean', description: 'Submit after typing. Default false.' }
          },
          required: ['ref', 'text']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'browser_press',
        description: "Press one key in Voxa's browser: enter, tab, escape, backspace, delete, up, down, left, right, pageup, pagedown, home, end, or space.",
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            key: { type: 'string', enum: Object.keys(PRESS_KEYS).filter((key) => key !== 'return' && key !== 'esc') }
          },
          required: ['key']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'browser_scroll',
        description: "Scroll the page in Voxa's browser and return the updated view.",
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            direction: { type: 'string', enum: ['up', 'down', 'left', 'right', 'top', 'bottom'] },
            amount: { type: 'integer', description: 'Scroll units 1-20. Default 1.' }
          },
          required: ['direction']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'browser_history',
        description: "Go back or forward in Voxa's browser history and return the page.",
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            direction: { type: 'string', enum: ['back', 'forward'] }
          },
          required: ['direction']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'browser_close',
        description: "Close Voxa's own browser window.",
        parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] }
      }
    }
  ];
}

function prepareArguments(name, rawArgs) {
  if (!isBrowserToolName(name)) throw new Error(`Unknown browser tool: ${name}`);
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
  const out = {};
  const takeString = (key, required, max) => {
    if (args[key] === undefined) {
      if (required) throw new Error(`${key} is required for ${name}.`);
      return;
    }
    if (typeof args[key] !== 'string') throw new Error(`${key} must be text.`);
    if (!args[key].trim() && required) throw new Error(`${key} is empty.`);
    if (args[key].length > max) throw new Error(`${key} is too long.`);
    out[key] = args[key];
  };
  if (name === 'browser_open') takeString('url', true, MAX_URL_CHARS);
  if (name === 'browser_click') {
    takeString('ref', true, 16);
    out.ref = out.ref.trim();
    if (!/^e\d{1,4}$/.test(out.ref)) throw new Error('ref must be an element id from browser_read, such as e4.');
  }
  if (name === 'browser_type') {
    takeString('ref', true, 16);
    out.ref = out.ref.trim();
    if (!/^e\d{1,4}$/.test(out.ref)) throw new Error('ref must be an element id from browser_read, such as e2.');
    takeString('text', true, 4000);
    if (args.submit !== undefined) {
      if (typeof args.submit !== 'boolean') throw new Error('submit must be true or false.');
      out.submit = args.submit;
    }
  }
  if (name === 'browser_press') {
    takeString('key', true, 20);
    out.key = out.key.trim().toLowerCase();
    if (!PRESS_KEYS[out.key]) throw new Error(`key must be one of: ${Object.keys(PRESS_KEYS).join(', ')}.`);
  }
  if (name === 'browser_scroll') {
    takeString('direction', true, 10);
    out.direction = out.direction.trim().toLowerCase();
    if (!['up', 'down', 'left', 'right', 'top', 'bottom'].includes(out.direction)) {
      throw new Error('direction must be up, down, left, right, top, or bottom.');
    }
    if (args.amount !== undefined) {
      const amount = Number(args.amount);
      if (!Number.isInteger(amount) || amount < 1 || amount > 20) throw new Error('amount must be a whole number from 1 to 20.');
      out.amount = amount;
    }
  }
  if (name === 'browser_history') {
    takeString('direction', true, 10);
    out.direction = out.direction.trim().toLowerCase();
    if (!['back', 'forward'].includes(out.direction)) throw new Error('direction must be back or forward.');
  }
  return out;
}

function clip(text, max = LIMITS.BROWSER_MAX_TOOL_RESULT_CHARS) {
  const value = String(text || '');
  return value.length > max ? `${value.slice(0, max)}\n[... truncated ${value.length - max} characters]` : value;
}

function formatSnapshot(snapshot) {
  if (!snapshot || snapshot.ok !== true) return String(snapshot?.error || 'The page could not be read.');
  const lines = [`URL: ${snapshot.url}`, `Title: ${snapshot.title || '(untitled)'}`];
  const elements = Array.isArray(snapshot.elements) ? snapshot.elements : [];
  if (elements.length) {
    lines.push('Interactive elements:');
    for (const el of elements) {
      let line = `[${el.ref}] ${el.kind}`;
      if (el.name) line += ` "${el.name}"`;
      if (el.kind === 'textbox') {
        line += el.value ? ` (value: "${el.value}")` : ' (empty)';
        if (el.placeholder && el.placeholder !== el.name) line += ` placeholder="${el.placeholder}"`;
      }
      if (typeof el.checked === 'boolean') line += el.checked ? ' (checked)' : ' (unchecked)';
      if (el.disabled) line += ' (disabled)';
      if (el.href) line += ` -> ${el.href}`;
      lines.push(line);
    }
  } else {
    lines.push('Interactive elements: (none found)');
  }
  if (snapshot.text) lines.push('Page text:', snapshot.text);
  lines.push(`Scroll: ${snapshot.scrollY || 0} of ${snapshot.scrollHeight || 0} px.`);
  return clip(lines.join('\n'));
}

// Runs in an isolated world through executeJavaScriptInIsolatedWorld. The DOM
// is shared with the page, but the refs Map stays out of page scripts' reach.
const ISOLATED_WORLD_ID = 1001;
const MAX_ELEMENTS = LIMITS.BROWSER_MAX_ELEMENTS;
const MAX_TEXT = LIMITS.BROWSER_MAX_TEXT_CHARS;
const SNAPSHOT_SCRIPT = `(() => {
  const MAX_ELEMENTS = ${MAX_ELEMENTS};
  const MAX_TEXT = ${MAX_TEXT};
  const clean = (value, max) => String(value == null ? '' : value).replace(/\\s+/g, ' ').trim().slice(0, max || 120);
  const visible = (el) => {
    const style = window.getComputedStyle(el);
    if (!style || style.visibility === 'hidden' || style.display === 'none') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const labelFor = (el) => {
    const aria = el.getAttribute('aria-label');
    if (aria) return clean(aria, 120);
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      let lab = '';
      const id = el.getAttribute('id');
      if (id) {
        try {
          const node = document.querySelector('label[for="' + CSS.escape(id) + '"]');
          if (node) lab = node.innerText || node.textContent || '';
        } catch {}
      }
      return clean(lab || el.getAttribute('placeholder') || el.getAttribute('name') || el.getAttribute('title') || el.getAttribute('type') || '', 120);
    }
    return clean(el.innerText || el.textContent || el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('name') || '', 120);
  };
  const selector = 'a[href], button, input:not([type=hidden]), textarea, select, summary, [role=button], [role=link], [role=textbox], [role=checkbox], [role=radio], [role=combobox], [contenteditable="true"], [onclick]';
  const refs = new Map();
  globalThis.__voxaRefs = refs;
  const elements = [];
  let counter = 0;
  let scanned = 0;
  for (const el of document.querySelectorAll(selector)) {
    if (elements.length >= MAX_ELEMENTS || scanned >= 4000) break;
    scanned += 1;
    if (!visible(el)) continue;
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const role = (el.getAttribute('role') || '').toLowerCase();
    let kind = tag;
    if (tag === 'a') kind = 'link';
    else if (tag === 'button' || tag === 'summary' || role === 'button') kind = 'button';
    else if (tag === 'select' || role === 'combobox') kind = 'select';
    else if (tag === 'textarea' || el.isContentEditable || role === 'textbox') kind = 'textbox';
    else if (tag === 'input') {
      if (type === 'checkbox' || type === 'radio') kind = type;
      else if (type === 'submit' || type === 'button' || type === 'reset') kind = 'button';
      else kind = 'textbox';
    }
    const item = { ref: 'e' + (++counter), kind, name: labelFor(el) };
    if (kind === 'link') {
      let href = el.href || '';
      if (href && !/^(https?:|mailto:)/i.test(href)) href = '';
      item.href = href.slice(0, 200);
    }
    if (kind === 'checkbox' || kind === 'radio') item.checked = Boolean(el.checked);
    if (kind === 'textbox') {
      const value = el.isContentEditable ? (el.innerText || '') : (el.value || '');
      item.value = clean(value, 80);
      const placeholder = el.getAttribute('placeholder') || el.getAttribute('aria-label') || '';
      if (placeholder) item.placeholder = clean(placeholder, 80);
    }
    if (el.disabled) item.disabled = true;
    el.setAttribute('data-voxa-ref', item.ref);
    refs.set(item.ref, el);
    elements.push(item);
  }
  for (const el of document.querySelectorAll('[data-voxa-ref]')) {
    if (!refs.has(el.getAttribute('data-voxa-ref'))) el.removeAttribute('data-voxa-ref');
  }
  let text = '';
  try { text = clean(document.body ? document.body.innerText : '', MAX_TEXT + 1).slice(0, MAX_TEXT); } catch {}
  return {
    ok: true,
    url: location.href,
    title: document.title || '',
    elements,
    text,
    scrollY: Math.round(window.scrollY || 0),
    scrollHeight: Math.round(document.documentElement ? document.documentElement.scrollHeight : 0)
  };
})()`;

function createBrowser({ logger } = {}) {
  let win = null;
  let loading = false;
  let lastLoadError = '';
  let waiters = [];

  function logInfo(message) {
    try { logger?.info('browser', message); } catch {}
  }

  function loadElectron() {
    const electron = require('electron');
    if (!electron || typeof electron.BrowserWindow !== 'function') {
      throw new Error('Voxa browser is only available inside the app window.');
    }
    return electron;
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
  }

  function flushWaiters() {
    const pending = waiters;
    waiters = [];
    for (const finish of pending) finish();
  }

  function currentWindow() {
    if (win && !win.isDestroyed()) return win;
    win = null;
    return null;
  }

  function ensureWindow() {
    const existing = currentWindow();
    if (existing) return existing;
    const { BrowserWindow } = loadElectron();
    win = new BrowserWindow({
      width: 1200,
      height: 840,
      minWidth: 720,
      minHeight: 480,
      show: false,
      autoHideMenuBar: true,
      backgroundColor: '#101012',
      title: 'Voxa Browser',
      webPreferences: {
        partition: BROWSER_PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false
      }
    });
    const wc = win.webContents;
    win.on('page-title-updated', (event, title) => {
      event.preventDefault();
      if (win && !win.isDestroyed()) win.setTitle(title ? `${title} - Voxa Browser` : 'Voxa Browser');
    });
    win.on('closed', () => {
      flushWaiters();
      win = null;
      loading = false;
    });
    wc.on('did-start-loading', () => {
      loading = true;
      lastLoadError = '';
    });
    wc.on('did-finish-load', () => {
      loading = false;
      lastLoadError = '';
      flushWaiters();
    });
    wc.on('did-stop-loading', () => {
      loading = false;
      flushWaiters();
    });
    wc.on('did-fail-load', (_event, code, description, _validatedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      loading = false;
      lastLoadError = `${description} (${code})`;
      flushWaiters();
    });
    wc.setWindowOpenHandler(({ url }) => {
      try {
        const safe = normalizeBrowserUrl(url);
        if (win && !win.isDestroyed()) win.loadURL(safe).catch(() => {});
      } catch {
        // Non-web popups stay closed.
      }
      return { action: 'deny' };
    });
    wc.on('will-navigate', (event, url) => {
      try {
        normalizeBrowserUrl(url);
      } catch {
        event.preventDefault();
      }
    });
    const ses = wc.session;
    try {
      ses.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
      ses.setPermissionCheckHandler(() => false);
    } catch {
      // A missing permission handler is non-fatal; the page simply never gets prompts.
    }
    logInfo(`Created Voxa Browser window on partition ${BROWSER_PARTITION}.`);
    return win;
  }

  function showWindow() {
    const w = currentWindow();
    if (!w) return;
    if (!w.isVisible()) w.show();
    try { w.focus(); } catch {}
  }

  function waitForLoad(timeoutMs) {
    const w = currentWindow();
    if (!w || !loading) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        waiters = waiters.filter((entry) => entry !== finish);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      timer.unref?.();
      waiters.push(finish);
    });
  }

  async function navigate(href) {
    const w = ensureWindow();
    showWindow();
    lastLoadError = '';
    logInfo(`Navigating to ${href}`);
    try {
      await w.loadURL(href);
    } catch (error) {
      if (error?.code !== 'ERR_ABORTED') {
        throw new Error(`Could not load ${href}: ${error?.message || 'navigation failed'}`);
      }
    }
    await waitForLoad(LIMITS.BROWSER_NAV_TIMEOUT_MS);
    if (lastLoadError) throw new Error(`Could not load ${href}: ${lastLoadError}`);
    await delay(120);
  }

  async function settle() {
    await delay(LIMITS.BROWSER_SETTLE_MS);
    const w = currentWindow();
    if (!w) return;
    if (loading) await waitForLoad(LIMITS.BROWSER_NAV_TIMEOUT_MS);
    await delay(80);
  }

  async function readSnapshot() {
    const w = currentWindow();
    if (!w) throw new Error("Voxa's browser is not open. Call browser_open first.");
    const url = w.webContents.getURL();
    if (!url || url === 'about:blank') throw new Error("No page is open in Voxa's browser. Call browser_open first.");
    try {
      const snapshot = await w.webContents.executeJavaScriptInIsolatedWorld(
        ISOLATED_WORLD_ID,
        [{ code: SNAPSHOT_SCRIPT }],
        true
      );
      return snapshot && typeof snapshot === 'object' ? snapshot : { ok: false, error: 'The page returned no readable content.' };
    } catch (error) {
      return { ok: false, error: `Could not read the page: ${error?.message || 'unknown error'}` };
    }
  }

  function pageEval(fnSource, arg) {
    const w = currentWindow();
    if (!w) throw new Error("Voxa's browser is not open. Call browser_open first.");
    return w.webContents.executeJavaScriptInIsolatedWorld(
      ISOLATED_WORLD_ID,
      [{ code: `(${fnSource})(${JSON.stringify(arg)})` }],
      true
    );
  }

  const CLICK_FN = `function (ref) {
    const el = globalThis.__voxaRefs && globalThis.__voxaRefs.get(ref);
    if (!el || !el.isConnected) return { ok: false, error: 'stale' };
    const label = String(el.innerText || el.getAttribute('aria-label') || el.value || el.getAttribute('name') || el.tagName || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
    try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}
    if (typeof el.focus === 'function') { try { el.focus({ preventScroll: true }); } catch {} }
    el.click();
    return { ok: true, label };
  }`;

  const TYPE_FN = `function (payload) {
    const el = globalThis.__voxaRefs && globalThis.__voxaRefs.get(payload.ref);
    if (!el || !el.isConnected) return { ok: false, error: 'stale' };
    try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}
    if (typeof el.focus === 'function') { try { el.focus({ preventScroll: true }); } catch {} }
    const tag = el.tagName;
    if (el.isContentEditable) {
      el.textContent = payload.text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: payload.text }));
    } else if (tag === 'INPUT' || tag === 'TEXTAREA') {
      const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value') && Object.getOwnPropertyDescriptor(proto, 'value').set;
      if (setter) setter.call(el, payload.text); else el.value = payload.text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      return { ok: false, error: 'not-editable' };
    }
    const value = el.isContentEditable ? (el.innerText || '') : (el.value || '');
    if (payload.submit) {
      const form = el.form || (typeof el.closest === 'function' ? el.closest('form') : null);
      if (form && typeof form.requestSubmit === 'function') {
        try { form.requestSubmit(); } catch { if (typeof form.submit === 'function') form.submit(); }
      } else {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      }
    }
    return { ok: true, value: String(value).replace(/\\s+/g, ' ').trim().slice(0, 80) };
  }`;

  const SCROLL_FN = `function (payload) {
    const amount = Math.max(1, Math.min(20, payload.amount || 1));
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1200;
    const y = Math.round(window.scrollY || 0);
    const maxY = Math.max(0, (document.documentElement ? document.documentElement.scrollHeight : 0) - vh);
    const direction = payload.direction;
    if (direction === 'top') window.scrollTo(0, 0);
    else if (direction === 'bottom') window.scrollTo(0, maxY);
    else if (direction === 'up') window.scrollBy(0, -Math.round(vh * 0.8) * amount);
    else if (direction === 'left') window.scrollBy(-Math.round(vw * 0.8) * amount, 0);
    else if (direction === 'right') window.scrollBy(Math.round(vw * 0.8) * amount, 0);
    else window.scrollBy(0, Math.round(vh * 0.8) * amount);
    return { ok: true, y: Math.round(window.scrollY || 0) };
  }`;

  async function execute(name, args) {
    switch (name) {
      case 'browser_open': {
        const href = normalizeBrowserUrl(args.url);
        await navigate(href);
        return `Opened ${href} in Voxa Browser.\n${formatSnapshot(await readSnapshot())}`;
      }
      case 'browser_read': {
        return formatSnapshot(await readSnapshot());
      }
      case 'browser_click': {
        const result = await pageEval(CLICK_FN, args.ref);
        if (!result?.ok) throw new Error(result?.error === 'stale' ? 'That element is no longer on the page. Call browser_read for fresh refs.' : 'The click did not run.');
        await settle();
        const fresh = await readSnapshot().catch((error) => ({ ok: false, error: error.message }));
        return `Clicked ${result.label ? `"${result.label}"` : args.ref}.\n${formatSnapshot(fresh)}`;
      }
      case 'browser_type': {
        const result = await pageEval(TYPE_FN, { ref: args.ref, text: args.text, submit: args.submit === true });
        if (!result?.ok) {
          if (result?.error === 'stale') throw new Error('That field is no longer on the page. Call browser_read for fresh refs.');
          if (result?.error === 'not-editable') throw new Error('That element is not a text field.');
          throw new Error('The text was not entered.');
        }
        await settle();
        const fresh = await readSnapshot().catch((error) => ({ ok: false, error: error.message }));
        return `Filled ${args.ref}${args.submit ? ' and submitted' : ''} (field now: "${result.value}").\n${formatSnapshot(fresh)}`;
      }
      case 'browser_press': {
        const w = currentWindow();
        if (!w) throw new Error("Voxa's browser is not open. Call browser_open first.");
        const keyCode = PRESS_KEYS[args.key];
        w.webContents.focus();
        w.webContents.sendInputEvent({ type: 'keyDown', keyCode });
        w.webContents.sendInputEvent({ type: 'keyUp', keyCode });
        await settle();
        const fresh = await readSnapshot().catch((error) => ({ ok: false, error: error.message }));
        return `Pressed ${args.key}.\n${formatSnapshot(fresh)}`;
      }
      case 'browser_scroll': {
        const result = await pageEval(SCROLL_FN, { direction: args.direction, amount: args.amount || 1 });
        if (!result?.ok) throw new Error('The page did not scroll.');
        await delay(120);
        const fresh = await readSnapshot().catch((error) => ({ ok: false, error: error.message }));
        return `Scrolled ${args.direction}.\n${formatSnapshot(fresh)}`;
      }
      case 'browser_history': {
        const w = currentWindow();
        if (!w) throw new Error("Voxa's browser is not open. Call browser_open first.");
        const history = w.webContents.navigationHistory;
        const canGo = args.direction === 'back' ? history.canGoBack() : history.canGoForward();
        if (!canGo) throw new Error(`There is no ${args.direction} page in Voxa Browser history.`);
        if (args.direction === 'back') history.goBack();
        else history.goForward();
        await settle();
        const fresh = await readSnapshot().catch((error) => ({ ok: false, error: error.message }));
        return `Went ${args.direction}.\n${formatSnapshot(fresh)}`;
      }
      case 'browser_close': {
        const w = currentWindow();
        if (!w) return 'Voxa Browser is already closed.';
        win = null;
        w.destroy();
        return 'Closed Voxa Browser.';
      }
      default:
        throw new Error(`Unknown browser tool: ${name}`);
    }
  }

  async function open(url, options = {}) {
    const href = normalizeBrowserUrl(url);
    await navigate(href);
    if (options.show !== false) showWindow();
    return readSnapshot();
  }

  async function search(query) {
    return open(googleSearchUrl(query));
  }

  function close() {
    const w = currentWindow();
    if (!w) return;
    win = null;
    try { w.destroy(); } catch {}
  }

  logInfo('Voxa browser module ready.');
  return {
    partition: BROWSER_PARTITION,
    definitions: toolDefinitions,
    isTool: isBrowserToolName,
    prepareArguments,
    execute,
    open,
    search,
    read: readSnapshot,
    formatSnapshot,
    close,
    get window() {
      return currentWindow();
    }
  };
}

function disposeBrowser(browser) {
  try { browser?.close(); } catch {}
}

module.exports = {
  BROWSER_PARTITION,
  BROWSER_TOOL_NAMES,
  isBrowserToolName,
  normalizeBrowserUrl,
  googleSearchUrl,
  toolDefinitions,
  prepareArguments,
  formatSnapshot,
  createBrowser,
  disposeBrowser
};
