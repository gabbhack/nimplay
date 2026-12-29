import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readIndex, toolchainSha256, indexPin } from '../../web/src/domain/prepared.ts';
import type { CompilerSpec } from '../../web/src/domain/compiler.ts';
const sha = 'a'.repeat(64);
const example = {
  id: 'hello',
  sourceSha256: sha,
  nimVersion: '2.4.4',
  toolchainSha256: sha,
  profile: 'nim-wasi-v1',
  abi: 'wasi_snapshot_preview1',
  wasmSha256: sha,
  wasmBytes: 1,
};

void test('Prepared examples use a closed, sorted index and a pinned article directory', () => {
  const valid = { schema: 1, examples: [example] };
  assert.deepEqual(readIndex(valid).get('hello'), example);
  for (const extra of [
    { url: '/extra' },
    { id: '..' },
    { id: 'a/b' },
    { nimVersion: 'latest' },
    { sourceSha256: sha.toUpperCase() },
    { profile: 'future' },
    { abi: '' },
    { toolchainSha256: '0' },
    { wasmBytes: 0 },
    { wasmBytes: 1.2 },
    { wasmBytes: 16777217 },
  ])
    assert.throws(() => readIndex({ ...valid, examples: [{ ...example, ...extra }] }));
  for (const bad of [
    null,
    [],
    { ...valid, other: true },
    { ...valid, schema: 2 },
    { ...valid, examples: [example, example] },
    { ...valid, examples: [example, { ...example, id: 'a' }] },
  ])
    assert.throws(() => readIndex(bad));
  const origin = 'https://article.example';
  assert.throws(() => indexPin('http://article.example', '/', sha, '10'));
  assert.equal(indexPin('http://127.0.0.1:8080', '/', sha, '10').base, 'http://127.0.0.1:8080/');
  assert.equal(indexPin(origin, '/docs/', sha, '1024').base, origin + '/docs/');
  for (const path of [
    '//elsewhere/',
    'https://other.example/',
    '/docs',
    '/../',
    '/a?x/',
    '/a#/',
    '/\\other/',
    '/%2e%2e/',
    null,
  ])
    assert.throws(() => indexPin(origin, path, sha, '1'));
  for (const size of ['0', '1e3', '1048577', '-2', null])
    assert.throws(() => indexPin(origin, '/', sha, size));
});

void test('Toolchain identity covers version, bridge and sorted components independently of release UI', async () => {
  const entry: CompilerSpec = {
    engine: 'Nim',
    version: '2.4.4',
    id: '2.4.4',
    formats: [],
    bridgeVersion: 1,
    files: { z: { sha256: sha, size: 1 }, a: { sha256: sha, size: 2 } },
  };
  const id = await toolchainSha256(entry);
  assert.equal(
    await toolchainSha256({
      ...entry,
      formats: ['run'],
      files: Object.fromEntries(Object.entries(entry.files).reverse()),
    }),
    id,
  );
  for (const change of [
    { bridgeVersion: 2 },
    { version: '2.4.2' },
    { files: { ...entry.files, z: { sha256: 'c'.repeat(64), size: 1 } } },
  ])
    assert.notEqual(await toolchainSha256({ ...entry, ...change }), id);
});
