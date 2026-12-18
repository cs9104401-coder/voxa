'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const { LIMITS } = require('./constants.cjs');

// agent-desktop ships 75 MCP tools. These are the headless-safe ones a voice
// assistant needs for ordinary desktop jobs; headed-only tools (drag, hover,
// mouse move, focus-window) and session/sandbox plumbing stay out.
const DESKTOP_TOOL_NAMES = Object.freeze([
  'list_apps',
  'list_windows',
  'snapshot',
  'find',
  'get',
  'is',
  'click',
  'type',
  'set_value',
  'clear',
  'press',
  'select',
  'toggle',
  'check',
  'uncheck',
  'scroll',
  'launch',
  'close_app',
  'list_surfaces',
  'wait',
  'clipboard_get',
  'clipboard_set',
  'clipboard_clear'
]);
const DESKTOP_TOOL_SET = new Set(DESKTOP_TOOL_NAMES);
// Pure reads are safe to repeat: a fresh read is often how the model verifies
// that its previous action actually changed the window.
const DESKTOP_READ_ONLY_TOOLS = new Set([
  'desktop_list_apps',
  'desktop_list_windows',
  'desktop_snapshot',
  'desktop_find',
  'desktop_get',
  'desktop_is',
  'desktop_list_surfaces'
]);

const DESKTOP_PREFIX = 'desktop_';

function isDesktopToolName(name) {
  return typeof name === 'string'
    && name.startsWith(DESKTOP_PREFIX)
    && DESKTOP_TOOL_SET.has(name.slice(DESKTOP_PREFIX.length));
}

function desktopBaseName(name) {
  return isDesktopToolName(name) ? name.slice(DESKTOP_PREFIX.length) : null;
}

function desktopToolName(name) {
  return `${DESKTOP_PREFIX}${name}`;
}

function stripJsonComments(text) {
  // Pass 1 drops // and /* */ comments outside string literals.
  let uncommented = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      uncommented += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      uncommented += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      if (i < text.length) uncommented += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      if (i < text.length) i += 1;
      continue;
    }
    uncommented += ch;
  }
  // Pass 2 drops trailing commas now that comments cannot hide } or ].
  let out = '';
  inString = false;
  escaped = false;
  for (let i = 0; i < uncommented.length; i += 1) {
    const ch = uncommented[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let look = i + 1;
      while (look < uncommented.length && /\s/.test(uncommented[look])) look += 1;
      if (uncommented[look] === '}' || uncommented[look] === ']') continue;
    }
    out += ch;
  }
  return out;
}

function readOpenCodeDesktopCommand() {
  const configDir = path.join(os.homedir(), '.config', 'opencode');
  for (const name of ['opencode.json', 'opencode.jsonc', 'config.json']) {
    try {
      const raw = JSON.parse(stripJsonComments(fs.readFileSync(path.join(configDir, name), 'utf8')));
      const entry = raw?.mcp?.['agent-desktop'];
      if (Array.isArray(entry?.command) && entry.command.length) {
        const [command, ...args] = entry.command.map(String);
        if (command.trim()) {
          const resolved = command.includes(path.sep) || command.includes('/') ? path.resolve(command) : command;
          const withArgs = args.length ? args : ['mcp'];
          return { command: resolved, args: withArgs.includes('mcp') ? withArgs : ['mcp', ...withArgs], source: 'opencode config' };
        }
      }
    } catch {
      // Missing or unreadable config is normal when OpenCode is not installed.
    }
  }
  return null;
}

function resolveDesktopCommand() {
  const explicit = String(process.env.VOXA_AGENT_DESKTOP || '').trim();
  if (explicit) return { command: path.resolve(explicit), args: ['mcp'], source: 'VOXA_AGENT_DESKTOP' };
  const configured = readOpenCodeDesktopCommand();
  if (configured) return configured;
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const npmRoot = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  for (const root of [path.join(npmRoot, 'npm', 'node_modules'), path.join(os.homedir(), 'AppData', 'Roaming', 'npm', 'node_modules')]) {
    const local = path.join(root, 'agent-desktop', 'bin', `agent-desktop-win32-${arch}.exe`);
    if (fs.existsSync(local)) return { command: local, args: ['mcp'], source: 'npm global install' };
  }
  return { command: 'agent-desktop', args: ['mcp'], source: 'PATH' };
}

function clampText(value, max = LIMITS.DESKTOP_MAX_TOOL_RESULT_CHARS) {
  const text = String(value || '');
  return text.length > max ? `${text.slice(0, max)}\n[... truncated ${text.length - max} characters]` : text;
}

function stripSessionProperty(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return;
  if (node.properties && typeof node.properties === 'object' && !Array.isArray(node.properties)) {
    delete node.properties.session;
    for (const child of Object.values(node.properties)) stripSessionProperty(child);
  }
  if (Array.isArray(node.required)) {
    node.required = node.required.filter((name) => name !== 'session');
  }
  if (node.items) stripSessionProperty(node.items);
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    if (Array.isArray(node[key])) node[key].forEach(stripSessionProperty);
  }
}

function sanitizeSchema(schema) {
  const copy = structuredClone(schema || {});
  stripSessionProperty(copy);
  if (copy && typeof copy === 'object' && copy.additionalProperties === undefined) copy.additionalProperties = false;
  return copy;
}

function sanitizeString(value, schema, label) {
  const text = String(value);
  if (schema?.enum && !schema.enum.includes(text)) {
    throw new Error(`${label} must be one of: ${schema.enum.join(', ')}.`);
  }
  const max = Math.min(Number(schema?.maxLength) || LIMITS.DESKTOP_MAX_ARGUMENT_CHARS, LIMITS.DESKTOP_MAX_ARGUMENT_CHARS);
  if (text.length > max) throw new Error(`${label} is too long (${text.length} characters, limit ${max}).`);
  return text;
}

function sanitizeLooseValue(value, label, depth) {
  if (depth > 6) throw new Error(`${label} is nested too deeply.`);
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`${label} must be a finite number.`);
    return value;
  }
  if (typeof value === 'string') {
    if (value.length > LIMITS.DESKTOP_MAX_ARGUMENT_CHARS) {
      throw new Error(`${label} is too long (limit ${LIMITS.DESKTOP_MAX_ARGUMENT_CHARS}).`);
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > 100) throw new Error(`${label} has too many items.`);
    return value.map((item, index) => sanitizeLooseValue(item, `${label}[${index}]`, depth + 1));
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length > 100) throw new Error(`${label} has too many properties.`);
    const result = {};
    for (const key of keys) {
      if (key === 'session') continue;
      result[key] = sanitizeLooseValue(value[key], `${label}.${key}`, depth + 1);
    }
    return result;
  }
  return undefined;
}

function sanitizeValue(schema, value, label, depth = 0) {
  if (depth > 6) throw new Error(`${label} is nested too deeply.`);
  if (!schema || typeof schema !== 'object') return value;
  const type = schema.type;
  if (type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object.`);
    const properties = schema.properties || {};
    const allowAdditional = schema.additionalProperties !== false;
    const result = {};
    for (const [key, child] of Object.entries(value)) {
      if (key === 'session') continue;
      if (properties[key]) {
        result[key] = sanitizeValue(properties[key], child, `${label}.${key}`, depth + 1);
      } else if (allowAdditional) {
        const sanitized = sanitizeLooseValue(child, `${label}.${key}`, depth + 1);
        if (sanitized !== undefined) result[key] = sanitized;
      }
    }
    for (const key of schema.required || []) {
      if (result[key] === undefined) throw new Error(`${label} is missing "${key}".`);
    }
    return result;
  }
  if (type === 'array') {
    if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);
    if (value.length > 100) throw new Error(`${label} has too many items.`);
    return value.map((item, index) => sanitizeValue(schema.items, item, `${label}[${index}]`, depth + 1));
  }
  if (type === 'integer' || type === 'number') {
    const number = Number(value);
    if (!Number.isFinite(number)) throw new Error(`${label} must be a number.`);
    if (type === 'integer' && !Number.isInteger(number)) throw new Error(`${label} must be a whole number.`);
    if (schema.minimum !== undefined && number < schema.minimum) throw new Error(`${label} must be at least ${schema.minimum}.`);
    if (schema.maximum !== undefined && number > schema.maximum) throw new Error(`${label} must be at most ${schema.maximum}.`);
    return number;
  }
  if (type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error(`${label} must be true or false.`);
    return value;
  }
  return sanitizeString(value, schema, label);
}

function prepareArguments(name, args, schema) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Tool arguments must be an object.');
  return sanitizeValue(sanitizeSchema(schema), args, name);
}

function contentText(result) {
  if (!result || typeof result !== 'object') return '';
  const parts = Array.isArray(result.content)
    ? result.content.map((entry) => (entry && entry.type === 'text' ? String(entry.text || '') : '')).filter(Boolean)
    : [];
  if (parts.length) return parts.join('\n');
  if (result.structuredContent !== undefined) {
    try {
      return JSON.stringify(result.structuredContent);
    } catch {
      return '';
    }
  }
  return '';
}

function parseEnvelope(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

function describeError(error) {
  if (!error) return 'The desktop action failed.';
  if (typeof error === 'string') return error;
  const code = error.code ? `${error.code}: ` : '';
  const message = error.message || JSON.stringify(error);
  const disposition = error.disposition?.retry ? ` (retry ${error.disposition.retry})` : '';
  return `${code}${message}${disposition}`;
}

function createDesktopClient({ log } = {}) {
  const resolved = resolveDesktopCommand();
  let child = null;
  let rl = null;
  let nextId = 0;
  let starting = null;
  let closed = false;
  let sessionStarted = false;
  let tools = [];
  let toolMap = null;
  const pending = new Map();
  const stderrTail = [];

  function formatStderr() {
    return stderrTail.join('').trim().slice(-600);
  }

  function rejectPending(error) {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  }

  function handleLine(line) {
    const text = String(line || '').trim();
    if (!text) return;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (message.id !== undefined && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else entry.resolve(message.result);
    }
  }

  function request(method, params, timeoutMs, signal) {
    if (!child || closed) return Promise.reject(new Error('The desktop driver is not running.'));
    if (signal?.aborted) return Promise.reject(new Error('The request was cancelled.'));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`The desktop driver did not answer ${method} within ${Math.round(timeoutMs / 1000)} seconds.`));
      }, timeoutMs);
      timer.unref?.();
      const onAbort = () => {
        if (!pending.has(id)) return;
        pending.delete(id);
        clearTimeout(timer);
        reject(new Error('The request was cancelled.'));
      };
      signal?.addEventListener?.('abort', onAbort, { once: true });
      pending.set(id, {
        resolve: (value) => {
          signal?.removeEventListener?.('abort', onAbort);
          resolve(value);
        },
        reject: (error) => {
          signal?.removeEventListener?.('abort', onAbort);
          reject(error);
        },
        timer
      });
      try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, (error) => {
          if (error && pending.has(id)) {
            pending.delete(id);
            clearTimeout(timer);
            reject(error);
          }
        });
      } catch (error) {
        pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  function notify(method, params) {
    if (!child || closed) return;
    try {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    } catch {
      // A broken pipe is surfaced by the next request or by the exit handler.
    }
  }

  async function start(signal) {
    if (closed) throw new Error('The desktop driver session is closed.');
    if (child && tools.length) return tools;
    if (starting) return starting;
    starting = (async () => {
      if (!child) {
        child = spawn(resolved.command, resolved.args, {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          env: { ...process.env }
        });
        const failedChild = child;
        child.on('error', (error) => {
          log?.warn('desktop', `Driver process error: ${error.message}`);
          if (child === failedChild) {
            child = null;
            rl?.close();
            rl = null;
            tools = [];
            toolMap = null;
            sessionStarted = false;
            failedChild.stdin?.destroy();
            failedChild.stdout?.destroy();
            failedChild.stderr?.destroy();
          }
          rejectPending(new Error(`The desktop driver could not start: ${error.message}`));
        });
        child.on('exit', (code, exitSignal) => {
          const detail = formatStderr();
          log?.info('desktop', `Driver exited (code=${code ?? 'null'}, signal=${exitSignal || 'none'})${detail ? `: ${detail}` : ''}`);
          rejectPending(new Error('The desktop driver stopped unexpectedly.'));
          child = null;
          rl?.close();
          rl = null;
          sessionStarted = false;
          tools = [];
          toolMap = null;
        });
        child.stdin.on('error', (error) => {
          log?.warn('desktop', `Driver input closed: ${error.message}`);
          rejectPending(new Error(`The desktop driver input closed: ${error.message}`));
        });
        child.stderr.on('data', (chunk) => {
          stderrTail.push(String(chunk));
          if (stderrTail.length > 20) stderrTail.shift();
        });
        rl = readline.createInterface({ input: child.stdout });
        rl.on('line', handleLine);
      }
      const init = await request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'voxa', version: '1.0.0' }
      }, LIMITS.DESKTOP_START_TIMEOUT_MS, signal);
      notify('notifications/initialized', {});
      const list = await request('tools/list', {}, LIMITS.DESKTOP_START_TIMEOUT_MS, signal);
      const available = Array.isArray(list?.tools) ? list.tools : [];
      // agent-desktop denies every interaction until its MCP server owns a
      // desktop session; the server does not create one until asked.
      const session = await request('tools/call', {
        name: 'desktop_session_start',
        arguments: {}
      }, LIMITS.DESKTOP_START_TIMEOUT_MS, signal);
      const sessionText = contentText(session);
      const sessionEnvelope = parseEnvelope(sessionText);
      if (session?.isError || sessionEnvelope?.ok === false) {
        throw new Error(`The desktop driver could not open a desktop session: ${describeError(sessionEnvelope?.error || sessionText || 'no session returned')}`);
      }
      sessionStarted = true;
      tools = available.filter((tool) => DESKTOP_TOOL_SET.has(String(tool.name || '').replace(DESKTOP_PREFIX, '')));
      toolMap = new Map(tools.map((tool) => [tool.name, tool]));
      const missing = DESKTOP_TOOL_NAMES.filter((name) => !toolMap.has(desktopToolName(name)));
      if (missing.length) log?.warn('desktop', `Driver is missing expected tools: ${missing.join(', ')}`);
      log?.info('desktop', `Connected to ${init?._meta?.['io.modelcontextprotocol/serverInfo']?.name || 'agent-desktop'} ${init?._meta?.['io.modelcontextprotocol/serverInfo']?.version || ''} with ${tools.length} desktop tools.`);
      return tools;
    })().finally(() => {
      starting = null;
    });
    return starting;
  }

  function definitions() {
    if (!toolMap) return [];
    return tools
      .map((tool) => {
        const description = String(tool.description || '').split('\n')[0].slice(0, 1200);
        return {
          type: 'function',
          function: {
            name: tool.name,
            description: `Desktop control through agent-desktop. ${description}`,
            parameters: sanitizeSchema(tool.inputSchema)
          }
        };
      });
  }

  async function callTool(prefixedName, args, { signal, timeoutMs = LIMITS.DESKTOP_CALL_TIMEOUT_MS } = {}) {
    const base = desktopBaseName(prefixedName);
    if (!base) throw new Error(`Unknown desktop tool: ${prefixedName}`);
    await start(signal);
    const definition = toolMap.get(prefixedName);
    if (!definition) throw new Error(`The desktop driver does not expose ${prefixedName}.`);
    const prepared = prepareArguments(prefixedName, args, definition.inputSchema);
    const result = await request('tools/call', { name: prefixedName, arguments: prepared }, timeoutMs, signal);
    const text = contentText(result);
    if (result?.isError) {
      return { ok: false, isError: true, text: text || 'The desktop action failed.', envelope: null };
    }
    const envelope = parseEnvelope(text);
    if (envelope && envelope.ok === false) {
      return { ok: false, isError: true, text: clampText(describeError(envelope.error)), envelope };
    }
    return {
      ok: true,
      isError: false,
      text: clampText(text || 'Done.'),
      envelope
    };
  }

  async function close() {
    if (closed) return;
    if (child && sessionStarted) {
      try {
        await request('tools/call', { name: 'desktop_session_end', arguments: {} }, 1500);
      } catch {
        // The driver may already be exiting; shutdown continues below.
      }
      sessionStarted = false;
    }
    closed = true;
    rejectPending(new Error('The desktop driver session closed.'));
    try {
      if (child) {
        child.stdin.end();
        const exiting = child;
        const timer = setTimeout(() => {
          try {
            exiting.kill();
          } catch {
            // Process already gone.
          }
        }, 1200);
        timer.unref?.();
      }
      rl?.close();
    } catch {
      // Best effort shutdown.
    }
    child = null;
    rl = null;
    tools = [];
    toolMap = null;
  }

  return {
    command: resolved.command,
    source: resolved.source,
    start,
    definitions,
    callTool,
    close,
    get connected() {
      return Boolean(child && tools.length);
    }
  };
}

function comboKeys(combo) {
  return String(combo || '').toLowerCase().split('+').map((part) => part.trim()).filter(Boolean);
}

// A destructive call always gets a spoken confirmation, even in Full Access.
function destructiveDesktopReason(name, args) {
  if (name === 'close_app') {
    return { kind: 'close', detail: `close ${args?.app || 'the app'}${args?.force === true ? ' by force' : ''}` };
  }
  if (name === 'press') {
    const keys = comboKeys(args?.combo);
    const joined = keys.join('+');
    if (/(^|\+)alt\+f4($|\+)/.test(joined) || /(^|\+)ctrl\+w($|\+)/.test(joined) || /(^|\+)ctrl\+shift\+w($|\+)/.test(joined)) {
      return { kind: 'close', detail: `send ${args?.combo} to close a window or tab` };
    }
    if (/(^|\+)(shift\+)?delete($|\+)/.test(joined) || /(^|\+)ctrl\+delete($|\+)/.test(joined) || /(^|\+)ctrl\+backspace($|\+)/.test(joined)) {
      return { kind: 'delete', detail: `send ${args?.combo} to delete content` };
    }
  }
  return null;
}

module.exports = {
  DESKTOP_TOOL_NAMES,
  DESKTOP_PREFIX,
  DESKTOP_READ_ONLY_TOOLS,
  resolveDesktopCommand,
  isDesktopToolName,
  desktopBaseName,
  desktopToolName,
  sanitizeSchema,
  prepareArguments,
  contentText,
  createDesktopClient,
  destructiveDesktopReason,
  stripJsonComments
};
