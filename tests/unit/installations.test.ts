import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  Component,
  DigestError,
  IntegrityError,
  sdkInstallations,
} from '../../web/src/infrastructure/installations.ts';

const base = new URL('https://cdn.example.org/prefix/artifacts/sha256/');
const names = [
  'nim.js',
  'nim.data',
  'nim.wasm',
  'wasi.js',
  'wasi_main.c',
  'clang.wasm.gz',
  'lld.wasm.gz',
  'sysroot.gz',
];
const sha256 = createHash('sha256').update('abc').digest('hex');
const spec = {
  id: '2.4.4',
  version: '2.4.4',
  engine: 'Nim',
  formats: [],
  files: Object.fromEntries(names.map((name) => [name, { size: 3, sha256 }])),
};
const install = (entries: unknown = [spec]) => sdkInstallations(entries, base, () => {});

void test('SDK imports and validates a complete stable inventory before touching browser APIs', () => {
  const [nim, next] = install([spec, { ...spec, id: '2.2.0', version: '2.2.0' }]);
  assert.ok(nim && next);
  assert.equal(nim.version, '2.4.4');
  assert.deepEqual(
    nim.files.map((file) => file.url),
    names.map((name) => base.href + sha256 + '/' + name),
  );
  assert.equal(nim.files[0], next.files[0]);
  const missing = { ...spec.files };
  delete missing['nim.js'];
  for (const invalid of [
    [],
    [spec, spec],
    [{ ...spec, engine: 'Nimony' }],
    [{ ...spec, revision: '1'.repeat(40) }],
    [{ ...spec, id: 'devel' }],
    [{ ...spec, version: '02.4.4', id: '02.4.4' }],
    [{ ...spec, files: missing }],
    [{ ...spec, files: { ...missing, 'other.js': spec.files['nim.js'] } }],
    [{ ...spec, files: { ...spec.files, 'nim.js': { size: 3, sha256: 'bad' } } }],
  ])
    assert.throws(() => install(invalid), IntegrityError);
});

void test('SDK checks network and stored bytes using the same fixed-size buffer', async (t) => {
  const file = install()[0]?.files[0];
  assert.ok(file);
  const signal = new AbortController().signal;
  let cancelled = 0;
  let response = new Response('abc');
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(response));
  assert.equal(new TextDecoder().decode(await file.download(signal)), 'abc');
  for (const text of ['ab', 'xyz']) {
    response = new Response(text);
    await assert.rejects(file.download(signal), IntegrityError);
  }
  const oversized = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('abcd'));
        },
        cancel() {
          cancelled++;
          throw Error('cancel failed');
        },
      }),
    );
  response = oversized();
  await assert.rejects(file.download(signal), IntegrityError);
  assert.equal(await file.readCached({ match: () => Promise.resolve(oversized()) }), undefined);
  assert.equal(cancelled, 2);
});

void test('SDK bypasses only failed HTTP reads on retry, preserving cancellation and digest errors', async (t) => {
  const file = install()[0]?.files[1];
  assert.ok(file);
  const signal = new AbortController().signal;
  const modes: unknown[] = [];
  let response: Response | undefined;
  t.mock.method(globalThis, 'fetch', (_url: string, options: RequestInit) => {
    modes.push(options.cache);
    return Promise.resolve(response ?? new Response('abc'));
  });
  for (const error of [
    Error('connection interrupted'),
    new TypeError('decode'),
    new DOMException('Stop', 'AbortError'),
  ]) {
    response = new Response(new ReadableStream({ start: (controller) => controller.error(error) }));
    await assert.rejects(file.download(signal), { message: error.message });
    response = undefined;
    await file.download(signal);
    assert.deepEqual(modes.splice(0), ['default', error.name === 'AbortError' ? 'default' : 'reload']);
  }
  const digest = t.mock.method(crypto.subtle, 'digest', () => Promise.reject(new TypeError('unavailable')));
  await assert.rejects(file.download(signal), DigestError);
  await assert.rejects(file.readCached({ match: () => Promise.resolve(new Response('abc')) }), DigestError);
  digest.mock.restore();
  await file.download(signal);
  assert.deepEqual(modes, ['default', 'default']);
});

void test('Only local WABT needs a shell reload after an unreadable response', async (t) => {
  const signal = new AbortController().signal;
  const modes: unknown[] = [];
  t.mock.method(globalThis, 'fetch', (_url: string, options: RequestInit) => {
    modes.push(options.cache);
    if (modes.length > 1) return Promise.resolve(new Response('abc'));
    const body = new ReadableStream({ start: (controller) => controller.error(new TypeError('decode')) });
    return Promise.resolve(new Response(body));
  });
  for (const [name, retry] of Object.entries({ 'nim.js': 'no-store', 'wabt.js': 'reload' })) {
    const file = new Component(name, '/compilers/' + name, { size: 3, sha256 }, () => {});
    await assert.rejects(file.download(signal), /decode/);
    await file.download(signal);
    await file.download(signal);
    assert.deepEqual(modes.splice(0), ['no-store', retry, 'no-store']);
  }
});

void test(
  'SDK cancellation releases a held cache read and leaves the next run usable',
  { timeout: 5000 },
  async (t) => {
    t.after(() => {
      Reflect.deleteProperty(globalThis, 'caches');
    });
    for (const phase of ['open', 'keys', 'match', 'stream']) {
      const nim = install()[0];
      const file = nim?.files[0];
      assert.ok(nim && file);
      const entered = Promise.withResolvers<undefined>();
      let held = true,
        cancelled = false;
      const stall = () => {
        entered.resolve(undefined);
        return new Promise<never>(() => {});
      };
      const stream = new ReadableStream<Uint8Array>(
        {
          pull: stall,
          cancel() {
            cancelled = true;
          },
        },
        { highWaterMark: 0 },
      );
      const cache = {
        keys: () => (held && phase === 'keys' ? stall() : Promise.resolve([{ url: file.url }])),
        match: () => {
          if (held && phase === 'match') return stall();
          return Promise.resolve(new Response(held && phase === 'stream' ? stream : 'abc'));
        },
      };
      const open = () => (held && phase === 'open' ? stall() : Promise.resolve(cache));
      Object.defineProperty(globalThis, 'caches', { configurable: true, value: { open } });
      const controller = new AbortController();
      const first = nim.ensureFiles(nim.fork(), [file], controller.signal);
      await entered.promise;
      held = false;
      controller.abort();
      await assert.rejects(
        Promise.race([first, new Promise((resolve) => setImmediate(resolve))]),
        { name: 'AbortError' },
        phase,
      );
      if (phase === 'stream') assert.ok(cancelled);
      const next = await nim.ensureFiles(nim.fork(), [file], new AbortController().signal);
      assert.equal(new TextDecoder().decode(next.files[file.name]), 'abc');
    }
  },
);

void test('SDK cancellation waits for the cache write and rollback', { timeout: 5000 }, async (t) => {
  const nim = install()[0];
  const file = nim?.files[0];
  assert.ok(nim && file);
  const started = Promise.withResolvers<undefined>();
  const write = Promise.withResolvers<undefined>();
  const deleting = Promise.withResolvers<undefined>();
  const rollback = Promise.withResolvers<undefined>();
  let writing = false;
  const cache = {
    keys: () => (writing ? new Promise<never>(() => {}) : Promise.resolve([])),
    put() {
      writing = true;
      started.resolve(undefined);
      return write.promise;
    },
    delete() {
      deleting.resolve(undefined);
      return rollback.promise;
    },
  };
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { open: () => Promise.resolve(cache) },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'caches');
  });
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response('abc')));
  const controller = new AbortController();
  let finished = false;
  const first = nim.ensureFiles(nim.fork(), [file], controller.signal).finally(() => {
    finished = true;
  });
  await started.promise;
  controller.abort();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(finished, false);
  write.resolve(undefined);
  await deleting.promise;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(finished, false);
  assert.equal(file.cached, true);
  rollback.resolve(undefined);
  // A fresh inventory after rollback could hold the scheduler slot indefinitely.
  await assert.rejects(Promise.race([first, new Promise((resolve) => setImmediate(resolve))]), {
    name: 'AbortError',
  });
  assert.equal(file.cached, false);
});

void test('Only a failed immutable component bypasses the HTTP cache on explicit retry', async (t) => {
  const [nim] = install();
  const bad = nim?.files[0],
    good = nim?.files[1];
  assert.ok(bad && good);
  const modes: unknown[] = [];
  t.mock.method(globalThis, 'fetch', (_url: string, options: RequestInit) => {
    modes.push(options.cache);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.redirect, 'error');
    return Promise.resolve(new Response(modes.length === 1 ? 'bad' : 'abc'));
  });
  const signal = new AbortController().signal;
  await assert.rejects(bad.download(signal), IntegrityError);
  await good.download(signal);
  await bad.download(signal);
  await bad.download(signal);
  assert.deepEqual(modes, ['default', 'default', 'reload', 'default']);
});
