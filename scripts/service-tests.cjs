'use strict';

// Behavioural tests for the Node service layer's error paths.
// These cover the places where a failure used to disappear instead of
// surfacing: provider detection, Ollama streaming, and media commands.
//
// Run: node scripts/service-tests.cjs

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');

const services = require('../lib/services.cjs');
const media = require('../lib/media-smtc.cjs');

let passed = 0;
let failed = 0;
const skips = [];

// Longest single test is the 8s media timeout, so this is a backstop, not a
// limit. Without it a test whose promise never settles lets the process exit
// silently when the event loop empties, and the run looks like a pass.
const TEST_TIMEOUT_MS = 20000;
let finished = false;

async function test(name, fn) {
  let timer;
  try {
    const backstop = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`test did not settle within ${TEST_TIMEOUT_MS}ms`)),
        TEST_TIMEOUT_MS
      );
    });
    const note = await Promise.race([fn(), backstop]);
    passed += 1;
    console.log(`PASS  ${name}${note ? `\n      ${note}` : ''}`);
  } catch (error) {
    if (error && error.skip) {
      skips.push(name);
      console.log(`SKIP  ${name}\n      ${error.message}`);
      return;
    }
    failed += 1;
    console.log(`FAIL  ${name}\n      ${error && error.message}`);
  } finally {
    clearTimeout(timer);
  }
}

function skip(reason) {
  const error = new Error(reason);
  error.skip = true;
  throw error;
}

/** Start a server on a fixed port, or report the port as busy. */
function listen(port, handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', (error) => reject(error));
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

function close(server) {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

function jsonReply(status, body) {
  return (req, res) => {
    // `Connection: close` keeps undici from pooling the socket. The detect tests
    // take turns on one fixed port, and a pooled socket to a server that has
    // since closed surfaces as "fetch failed" instead of the real status.
    res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
    res.end(body);
  };
}

/**
 * Run `fn` against a server on an ephemeral port and a matching port list.
 * The default ports are the ones the app probes in production, but a developer
 * with FreeLLMAPI running would otherwise always collide with them.
 */
async function withDetectPort(handler, fn) {
  const server = await listen(0, handler);
  try {
    return await fn(server.address().port);
  } finally {
    await close(server);
  }
}

async function run() {
  // ── detectFreeLlmApi ────────────────────────────────────────────────────────
  // The original accepted any resolved fetch, so a 404 or 500 on the port was
  // saved as a working provider and failed on the first chat call instead.

  await test('detectFreeLlmApi rejects a port that answers 500', () =>
    withDetectPort(jsonReply(500, 'not freellm'), async (port) => {
      await assert.rejects(() => services.detectFreeLlmApi([port]), /HTTP 500/);
      return 'a 500 is no longer reported as a working FreeLLMAPI endpoint';
    }));

  await test('detectFreeLlmApi rejects a port that answers 404', () =>
    withDetectPort(jsonReply(404, 'nope'), async (port) => {
      await assert.rejects(() => services.detectFreeLlmApi([port]), /HTTP 404/);
      return 'a 404 is reported with its status, not swallowed';
    }));

  await test('detectFreeLlmApi accepts a port that answers 200', () =>
    withDetectPort(jsonReply(200, '{"data":[]}'), async (port) => {
      const found = await services.detectFreeLlmApi([port]);
      assert.strictEqual(found.url, `http://127.0.0.1:${port}/v1`);
      return 'the happy path still detects a real server';
    }));

  await test('detectFreeLlmApi keeps the production default ports', async () => {
    // main.cjs:3853 calls this with no arguments; the ports argument exists so
    // the tests above can avoid colliding with a real FreeLLMAPI instance.
    const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'services.cjs'), 'utf8');
    assert.match(
      source,
      /async function detectFreeLlmApi\(ports = \[31415, 3001\]\)/,
      'the no-argument call must still probe 31415 then 3001'
    );
    return 'the no-argument call still probes 31415 then 3001';
  });

  // ── pullOllamaModel ─────────────────────────────────────────────────────────
  // The stream reader was never cancelled, and a mid-stream error had to reach
  // the caller rather than leaving a stalled connection behind.

  await test('pullOllamaModel resolves on a clean stream', async () => {
    const server = await listen(0, (req, res) => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write('{"status":"pulling","completed":5,"total":10}\n');
      res.write('{"status":"success"}\n');
      res.end();
    });
    try {
      const port = server.address().port;
      const result = await services.pullOllamaModel(`http://127.0.0.1:${port}`, 'tiny', null, null);
      assert.strictEqual(result.ok, true);
      assert.strictEqual(result.model, 'tiny');
      assert.strictEqual(result.progress.percent, 100);
    } finally {
      await close(server);
    }
    return 'progress reaches 100 and the promise resolves';
  });

  await test('pullOllamaModel rejects when the stream reports an error', async () => {
    const server = await listen(0, (req, res) => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write('{"status":"pulling","completed":1,"total":10}\n');
      res.write('{"error":"model not found"}\n');
      res.end();
    });
    try {
      const port = server.address().port;
      await assert.rejects(
        () => services.pullOllamaModel(`http://127.0.0.1:${port}`, 'missing', null, null),
        /model not found/
      );
    } finally {
      await close(server);
    }
    return 'the server error reaches the caller intact';
  });

  await test('pullOllamaModel rejects a non-2xx response', async () => {
    const server = await listen(0, jsonReply(500, 'boom'));
    try {
      const port = server.address().port;
      await assert.rejects(
        () => services.pullOllamaModel(`http://127.0.0.1:${port}`, 'x', null, null),
        /Ollama returned 500/
      );
    } finally {
      await close(server);
    }
  });

  // ── runMediaCommand ─────────────────────────────────────────────────────────
  // Resolution used to depend entirely on the child's 'close' event, so a
  // process that ignored kill() left the promise pending forever.

  await test('runMediaCommand settles for an unsupported action', async () => {
    const result = await media.runMediaCommand('nonsense');
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'unsupported');
  });

  await test('runMediaCommand settles for a real action', async () => {
    if (process.platform !== 'win32') skip('SMTC is Windows only');
    const started = Date.now();
    const result = await media.runMediaCommand('toggle');
    const elapsed = Date.now() - started;
    assert.strictEqual(typeof result.ok, 'boolean');
    assert.ok(elapsed < 12000, `settled after ${elapsed}ms, expected under 12s`);
    return `settled in ${elapsed}ms with ${result.ok ? 'ok' : `reason "${result.reason}"`}`;
  });

  await test('runMediaCommand settles when the child ignores kill()', async () => {
    if (process.platform !== 'win32') skip('SMTC is Windows only');
    // A wedged PowerShell process that never emits 'close' and ignores kill().
    // Resolution used to depend entirely on 'close', so this left the promise
    // pending forever and the media control vanished with no log.
    const cp = require('node:child_process');
    const realSpawn = cp.spawn;
    const modulePath = require.resolve('../lib/media-smtc.cjs');
    const stream = { setEncoding() {}, on() {} };
    cp.spawn = () => ({
      stdout: stream,
      stderr: stream,
      kill() {},
      on() { return this; }
    });
    try {
      delete require.cache[modulePath];
      const { runMediaCommand } = require(modulePath);
      const started = Date.now();
      const result = await runMediaCommand('toggle');
      const elapsed = Date.now() - started;
      assert.strictEqual(result.ok, false, 'a timed-out command must not report success');
      assert.strictEqual(result.reason, 'timeout');
      assert.ok(elapsed >= 7500, `settled after ${elapsed}ms, before the 8s timeout could fire`);
      return `settled in ${elapsed}ms with reason "timeout" although the child never closed`;
    } finally {
      cp.spawn = realSpawn;
      delete require.cache[modulePath];
    }
  });

  // ── Whisper restart contract ────────────────────────────────────────────────
  // stopExistingWhisper cannot be reached from outside the module, so the
  // contract is pinned at the source: it must return a boolean and every caller
  // must honour it. Without this, a failed stop spawns into a dead port and
  // surfaces as a misleading startup timeout.

  await test('every stopExistingWhisper call site checks the result', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'services.cjs'), 'utf8');
    assert.match(source, /if \(health\.status === 'unreachable'\) return true;/, 'the success path must return true');
    assert.match(source, /return false;/, 'the timeout path must return false');
    const guarded = source.match(/if \(!\(await stopExistingWhisper\(existing\)\)\)/g) || [];
    const total = source.match(/await stopExistingWhisper\(existing\)/g) || [];
    assert.strictEqual(guarded.length, total.length, `${total.length} call sites, only ${guarded.length} guarded`);
    assert.ok(guarded.length >= 2, `expected at least 2 call sites, found ${guarded.length}`);
    return `${guarded.length} call sites guarded`;
  });

  finished = true;
  console.log('');
  if (skips.length) console.log(`${skips.length} skipped: ${skips.join(', ')}`);
  console.log(`${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

process.on('exit', () => {
  if (finished) return;
  console.log('\nSUITE DID NOT FINISH — a test left a promise pending.');
  process.exitCode = 1;
});

run().catch((error) => {
  console.error('Service test harness failed:', error);
  process.exitCode = 1;
});
