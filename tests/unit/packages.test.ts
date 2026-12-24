import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {
  canonicalSelection,
  install,
  checkLimits,
  projectGraph,
  PackageFailure,
  registryIndex,
  type InstalledGraph,
} from '../../web/src/domain/packages.ts';
import { manifest } from '../../web/src/domain/nimble.ts';
import { resourceKind, resourcePath, sourceFiles } from '../../web/src/domain/package-resources.ts';
import {
  RegistryService,
  Storage,
  Transport,
  loadRegistry,
  changePackage,
} from '../../web/src/application/packages.ts';

const oldSha = 'a'.repeat(40),
  newSha = 'b'.repeat(40);
const registry = registryIndex([
  { name: 'kit', url: 'https://github.com/x/kit', method: 'git' },
  { name: 'common', url: 'https://github.com/x/common', method: 'git' },
  { name: 'OldCommon', alias: 'common' },
]);
const roots = new Map([['kit', undefined]]);
function cached(): InstalledGraph {
  return new Map([
    ['kit', { name: 'kit', direct: true, sha: oldSha, dependencies: ['common'], files: [], size: 1 }],
    ['common', { name: 'common', sha: oldSha, dependencies: [], files: [], size: 64 * 1024 * 1024 - 1 }],
  ]);
}

void test('Nimble reads only top-level literals and refuses computed expressions', () => {
  const values = manifest(`description = """
requires "wrong"
"""
srcDir = "lib"; installExt = @["H", ".bin"]
requires("nim >= 1.6", "common")
task test, "not executed":
  requires "ignored"`);
  assert.equal(values.dir, 'lib');
  assert.deepEqual(values.extensions, ['h', 'bin']);
  assert.deepEqual([...values.requires], ['common']);
  assert.throws(() => manifest('requires "kit" & suffix'), /Use string literals/);
  assert.throws(() => manifest('installExt = @["h"] & extra'), /Use string literals/);
});

void test('registry aliases resolve out of order and cycles are ignored', () => {
  const entries = [
    { name: 'common', url: 'https://github.com/x/common', method: 'git' },
    { name: 'old', alias: 'intermediate' },
    { name: 'com_mon', alias: 'common' },
    { name: 'intermediate', alias: 'common' },
    { name: 'left', alias: 'right' },
    { name: 'right', alias: 'left' },
  ];
  for (const list of [entries, entries.slice().reverse()]) {
    const index = registryIndex(list);
    assert.equal(index.get('old')?.name, 'common');
    assert.ok(index.get('common')?.search?.includes('com_mon'));
    assert.equal(index.get('left'), undefined);
    assert.equal(index.get('right'), undefined);
  }
});

void test('the registry accepts only package names that projects and storage can reload', () => {
  const names = [127, 128, 129].map((length) => 'x'.repeat(length));
  const index = registryIndex(names.map((name) => ({ name })));
  assert.deepEqual([...index.keys()], names.slice(0, 2));
});

void test('a concurrent external install cannot add another spelling of the same dependency', () => {
  const pkg = { external: true, repo: 'other/Util', dependencies: [], sha: oldSha, files: [], size: 0 };
  const graph: InstalledGraph = new Map([['Util', { ...pkg, name: 'Util' }]]);
  const next: InstalledGraph = new Map([['util', { ...pkg, name: 'util', sha: newSha }]]);
  assert.throws(() => install(graph, 'util', next, false, new Map(), new Map()), /another tab/);
});

void test('C toolchain paths respect the 255-byte component limit', () => {
  const directory = ('d'.repeat(200) + '/').repeat(20);
  assert.equal(resourceKind(directory + 'f'.repeat(59) + '.c', 'kit'), 'unit');
  assert.equal(resourceKind(directory + 'f'.repeat(60) + '.c', 'kit'), 'overlong');
  assert.equal(resourceKind('ф'.repeat(126) + '1.c', 'kit'), 'unit');
  assert.equal(resourceKind('ф'.repeat(127) + '.c', 'kit'), 'overlong');
});

void test('resource filtering preserves paths and distinguishes C units from headers', () => {
  const entries = ['kit.nim', 'Kit.H', 'A.inc', 'файлы/a 2.bin', 'other.C', 'source.c', 'x/../y.h'].map(
    (path) => ({ path, size: 1 }),
  );
  const files = sourceFiles(
    entries,
    entries.filter((f) => resourcePath(f.path)),
    '',
    'kit',
  );
  assert.deepEqual(
    files.files.map((f) => resourceKind(f.path, 'kit')),
    ['module', 'header', 'header', 'asset', 'unit'],
  );
  assert.equal(files.size, 5);
  assert.equal(files.skipped.length, 2);
});

void test('a stale shared graph cannot change project pins, including an unresolved alias', () => {
  const graph = cached();
  const pins = projectGraph(graph, roots, new Map(), true).pins;
  const common = graph.get('common');
  assert.ok(common);
  graph.set('common', { ...common, sha: newSha });
  const selected = projectGraph(graph, roots, pins, true);
  assert.equal(selected.pins.get('common'), oldSha);
  assert.deepEqual(
    selected.mounted.map((pkg) => pkg.name),
    ['kit'],
  );
  const aliased = new Map([...roots, ['old_common', 'v2']]);
  assert.deepEqual(
    projectGraph(graph, aliased, new Map(), false).mounted.map((pkg) => pkg.name),
    ['kit'],
  );
  const lock = new Map([['OldCommon', oldSha]]);
  const pending = projectGraph(graph, new Map([['common', undefined]]), lock, false);
  assert.deepEqual(pending.pins, lock);
  assert.deepEqual(pending.mounted, []);
  const canonical = canonicalSelection(registry, aliased, new Map([['OldCommon', newSha]]));
  assert.equal(canonical.roots.get('common'), 'v2');
  assert.equal(canonical.locks.get('common'), newSha);
  assert.throws(
    () => canonicalSelection(registry, new Map([...aliased, ['common', 'v1']]), pins),
    /Conflicting/,
  );
  assert.throws(
    () => canonicalSelection(registry, roots, new Map([...pins, ['OldCommon', newSha]])),
    /Conflicting/,
  );
});

void test('Replace releases orphaned dependencies before checking the size limit', () => {
  const graph = cached();
  const replacement: InstalledGraph = new Map([
    ['kit', { name: 'kit', dependencies: [], files: [], size: 10 }],
  ]);
  const next = install(graph, 'kit', replacement, true, roots, new Map());
  assert.deepEqual([...next.keys()], ['kit']);
  checkLimits(next);
  assert.throws(() => {
    checkLimits(new Map([...graph, ...replacement]));
  }, /size limit/);
  const kit = graph.get('kit');
  assert.ok(kit);
  assert.throws(() => {
    checkLimits(new Map([['kit', { ...kit, files: Array(4097) }]]));
  }, /file limit/);
});

function fixture(read: (signal: AbortSignal) => Promise<Blob>, latest: InstalledGraph | null = new Map()) {
  const events: string[] = [];
  const services = Layer.mergeAll(
    Layer.succeed(RegistryService, () => Promise.resolve(registry)),
    Layer.succeed(Transport, ({ name }) => {
      events.push('resolve:' + name);
      const files = Array.from({ length: 5 }, (_, i) => ({ path: `${name}${i}.nim`, size: 1 }));
      return Promise.resolve({
        files,
        sha: newSha,
        requires: new Set(name === 'kit' ? ['common'] : []),
        size: 5,
        root: '',
        skipped: [],
        read: (file, signal) => {
          events.push('read:' + file.path);
          return read(signal);
        },
      });
    }),
    Layer.succeed(Storage, {
      initial: new Map(),
      commit: (mutate) => {
        events.push('commit');
        return Promise.resolve(latest && mutate(latest));
      },
    }),
  );
  const operation = Effect.gen(function* () {
    const index = yield* loadRegistry;
    const item = index.get('kit');
    assert.ok(item);
    return yield* changePackage({
      item,
      index,
      replace: false,
      stored: new Map(),
      temporary: new Map(),
      installed: new Map(),
      roots,
      locks: new Map(),
      progress: () => {},
      approve: () => false,
    });
  });
  const result = Effect.either(operation).pipe(Effect.provide(services));
  async function run(signal = new AbortController().signal) {
    const value = await Effect.runPromise(result, { signal });
    return value._tag === 'Left' ? value.left : value.right;
  }
  return { events, run };
}

void test('resolve all manifests first and keep a complete in-memory graph when storage fails', async () => {
  const { events, run } = fixture(() => Promise.resolve(new Blob(['a'])), null);
  const completed = await run();
  assert.deepEqual(events.slice(0, 3), ['resolve:kit', 'resolve:common', 'read:kit0.nim']);
  assert.equal(events.at(-1), 'commit');
  assert.ok(!(completed instanceof PackageFailure));
  assert.equal(completed.stored.size, 0);
  assert.deepEqual([...completed.temporary.keys()], ['kit', 'common']);
  assert.equal(completed.locks.get('common'), newSha);
});

void test('a concurrent installation cannot replace the planned root or dependency pins', async () => {
  const { run } = fixture(() => Promise.resolve(new Blob(['a'])), cached());
  const completed = await run();
  assert.ok(!(completed instanceof PackageFailure));
  for (const name of ['kit', 'common']) {
    assert.equal(completed.stored.get(name)?.sha, oldSha);
    assert.equal(completed.locks.get(name), newSha);
  }
});

void test('an oversized concurrent cache is rejected at commit without memory fallback', async () => {
  const latest: InstalledGraph = new Map([
    ['other', { name: 'other', dependencies: [], files: [], size: 64 * 1024 * 1024 }],
  ]);
  const { run } = fixture(() => Promise.resolve(new Blob(['a'])), latest);
  const completed = await run();
  assert.ok(completed instanceof PackageFailure);
  assert.equal(completed.action, 'Omit');
  assert.equal(completed.latest, latest);
  assert.equal(latest.size, 1);
});

void test('an already cancelled installation never resolves a dependency', async () => {
  const { events, run } = fixture(() => Promise.resolve(new Blob()));
  await assert.rejects(run(AbortSignal.abort()));
  assert.deepEqual(events, []);
});

void test('out-of-order reads preserve file order and late cancellation leaves one complete commit', async () => {
  const controller = new AbortController();
  const first = Promise.withResolvers<Blob>();
  let count = 0;
  const { events, run } = fixture(() => {
    const index = count++;
    if (index === 0) return first.promise;
    if (index === 4) first.resolve(new Blob(['0']));
    return Promise.resolve(new Blob([String(index)]));
  });
  const result = await run(controller.signal);
  controller.abort();
  assert.ok(!(result instanceof PackageFailure));
  const files = result.stored.get('kit')?.files ?? [];
  assert.deepEqual(
    files.map((file) => file.path),
    Array.from({ length: 5 }, (_, i) => `kit${i}.nim`),
  );
  assert.deepEqual(await Promise.all(files.map((file) => file.data.text())), ['0', '1', '2', '3', '4']);
  assert.equal(events.filter((event) => event === 'commit').length, 1);
});

void test('a failed file cancels its three siblings and keeps the original failure action', async () => {
  for (const [failure, action] of [
    [new TypeError('offline'), 'Retry'],
    [new PackageFailure('too large', 'Omit'), 'Omit'],
    [Error('invalid data'), 'Notice'],
  ] as const) {
    const signals: AbortSignal[] = [];
    const { events, run } = fixture(
      (signal) =>
        new Promise((_, reject) => {
          signals.push(signal);
          if (signals.length === 4) reject(failure);
          else signal.addEventListener('abort', () => reject(Error('Cancelled')), { once: true });
        }),
    );
    const result = await run();
    assert.ok(result instanceof PackageFailure);
    assert.equal(result.message, 'kit: ' + failure.message);
    assert.equal(result.action, action);
    assert.equal(signals.length, 4);
    assert.ok(signals.slice(0, 3).every((signal) => signal.aborted));
    assert.equal(events.includes('commit'), false);
  }
});

void test('interruption aborts four outstanding HTTP reads without committing a partial graph', async () => {
  const controller = new AbortController();
  const signals: AbortSignal[] = [];
  const { events, run } = fixture(
    (signal) =>
      new Promise((_, reject) => {
        signals.push(signal);
        signal.addEventListener('abort', () => reject(Error('Cancelled')));
        if (signals.length === 4) queueMicrotask(() => controller.abort());
      }),
  );
  await assert.rejects(run(controller.signal));
  assert.equal(signals.length, 4);
  assert.ok(signals.every((signal) => signal.aborted));
  assert.equal(events.includes('commit'), false);
});

void test('offline Remove and Use preserve unknown alias pins until registry lookup', async () => {
  const installed = cached();
  const extra = { name: 'extra', direct: true, dependencies: [], sha: oldSha, files: [], size: 0 };
  installed.set('extra', extra);
  for (const removing of [true, false]) {
    const selection = new Map(roots);
    if (removing) selection.set('extra', undefined);
    const { pins } = projectGraph(installed, selection, new Map([['OldCommon', newSha]]), false);
    const job = changePackage({
      item: extra,
      index: undefined,
      replace: false,
      stored: installed,
      temporary: new Map(),
      installed,
      roots: selection,
      locks: pins,
      progress: () => {},
      approve: () => false,
    });
    const updated = await Effect.runPromise(
      job.pipe(
        Effect.provideService(Transport, () => Promise.reject(Error('Unexpected request'))),
        Effect.provideService(Storage, {
          initial: installed,
          commit: (mutate) => Promise.resolve(mutate(installed)),
        }),
      ),
    );
    assert.equal(updated.locks.get('OldCommon'), newSha);
    assert.equal(updated.locks.has('common'), false);
  }
});
