import assert from 'node:assert/strict';
import test from 'node:test';
import { checkLock } from '../tools/npm-policy.mjs';

const now = Date.parse('2026-03-08T12:00:00Z');
const cutoff = now - 168 * 3600000;
const time = (delta) => new Date(cutoff + delta).toISOString();
const manifest = { private: true, devDependencies: { kit: '1.0.0' } };
const root = { devDependencies: manifest.devDependencies };
const lock = (packages) => ({ lockfileVersion: 3, packages: { '': root, ...packages } });
const entry = (name, version = '1.0.0') => ({
  version,
  integrity: 'sha512-' + Buffer.alloc(64).toString('base64'),
  resolved: 'https://registry.npmjs.org/' + name + '/-/' + name.split('/').at(-1) + '-' + version + '.tgz',
});
const known = { 'node_modules/kit': entry('kit') };
const base = lock(known);

test('Unchanged releases need no registry, including a moved nested release', async () => {
  const unexpected = () => assert.fail('Unexpected registry request');
  await checkLock(manifest, base, base, unexpected);
  await checkLock(
    manifest,
    lock({ ...known, 'node_modules/kit/node_modules/kit': entry('kit') }),
    base,
    unexpected,
  );
});

test('Check scoped and platform-only releases once per name, including aliases', async () => {
  const candidate = lock({
    ...known,
    'node_modules/kit/node_modules/@scope/os': { ...entry('@scope/os'), optional: true, os: ['darwin'] },
    'node_modules/alias': { ...entry('@scope/os', '2.0.0'), name: '@scope/os' },
  });
  const calls = [];
  await checkLock(
    manifest,
    candidate,
    base,
    (name) => {
      calls.push(name);
      return { '1.0.0': time(0), '2.0.0': time(-1) };
    },
    now,
  );
  assert.deepEqual(calls, ['@scope/os']);
  for (const date of [time(1), undefined, 'invalid', '2026-02-29T11:00:00Z', '2026-03-01T12:00:00.0001Z']) {
    await assert.rejects(
      checkLock(manifest, candidate, base, () => ({ '1.0.0': time(-1), '2.0.0': date }), now),
      /@scope\/os@2/,
    );
  }
});

test('Reject unfrozen pins, links, non-registry tarballs and changed or malformed integrity', async () => {
  for (const override of [
    { link: true },
    { resolved: 'file:kit' },
    { resolved: 'git+https://github.com/org/kit.git' },
    { resolved: 'https://example.org/kit/-/kit-1.0.0.tgz' },
    { resolved: 'https://registry.npmjs.org/kit/-/other-1.0.0.tgz' },
    { integrity: 'sha512-abc' },
    { integrity: 'sha512-' + Buffer.alloc(64, 1).toString('base64') },
  ]) {
    await assert.rejects(
      checkLock(manifest, lock({ 'node_modules/kit': { ...entry('kit'), ...override } }), base),
    );
  }
  const devDependencies = { kit: '^1.0.0' };
  await assert.rejects(
    checkLock({ ...manifest, devDependencies }, lock({ ...known, '': { devDependencies } }), base),
    /exact pin/,
  );
});
