// Run from the trusted base before installing anything from a pull request.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const registry = 'https://registry.npmjs.org/';
const version = /^\d+\.\d+\.\d+(?:-[\da-zA-Z.-]+)?(?:\+[\da-zA-Z.-]+)?$/;
const week = 7 * 24 * 60 * 60 * 1000;

function releases(lock) {
  assert.equal(lock.lockfileVersion, 3);
  assert.ok(lock.packages['']);
  const result = new Map();
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path) continue;
    const segments = path.split(/(?:^|\/)node_modules\//);
    assert.equal(segments.shift(), '');
    for (const segment of segments) assert.match(segment, /^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/);
    const name = entry.name ?? segments.at(-1);
    assert.match(name, /^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/);
    assert.match(entry.version, version);
    const id = name + '@' + entry.version;
    assert.ok(!entry.link && !entry.inBundle, id);
    assert.equal(
      entry.resolved,
      registry + name + '/-/' + name.split('/').at(-1) + '-' + entry.version + '.tgz',
      id,
    );
    assert.match(entry.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
    assert.equal(
      Buffer.from(entry.integrity.slice(7), 'base64').toString('base64'),
      entry.integrity.slice(7),
      id,
    );
    if (result.has(id)) assert.equal(entry.integrity, result.get(id).integrity, id);
    result.set(id, { name, version: entry.version, integrity: entry.integrity });
  }
  return result;
}

async function publicationTimes(name) {
  const url = registry + encodeURIComponent(name);
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw Error('HTTP ' + response.status);
      return (await response.json()).time;
    } catch (cause) {
      if (attempt === 2) throw Error('Cannot verify release dates for ' + name, { cause });
      await delay(1000 * (attempt + 1));
    }
  }
}

export async function checkLock(manifest, lock, base, times = publicationTimes, now = Date.now()) {
  assert.equal(manifest.private, true);
  assert.ok(!manifest.workspaces && !manifest.overrides, 'Review workspace or override policy first');
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.deepEqual(lock.packages[''][field], manifest[field]);
    for (const [name, pin] of Object.entries(manifest[field] ?? {})) {
      assert.match(pin, version, name + ' needs an exact pin');
      assert.equal(lock.packages['node_modules/' + name]?.version, pin, name);
    }
  }
  const known = releases(base);
  const dates = new Map();
  for (const [id, item] of releases(lock)) {
    if (known.has(id)) {
      assert.equal(item.integrity, known.get(id).integrity, id + ' integrity changed');
      continue;
    }
    if (!dates.has(item.name)) dates.set(item.name, await times(item.name));
    const published = dates.get(item.name)?.[item.version];
    assert.match(
      published ?? '',
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/,
      'Missing UTC release time for ' + id,
    );
    const timestamp = Date.parse(published);
    assert.ok(Number.isFinite(timestamp), 'Invalid release time for ' + id);
    assert.equal(
      new Date(timestamp).toISOString(),
      published.includes('.') ? published : published.replace('Z', '.000Z'),
      'Invalid release time for ' + id,
    );
    assert.ok(timestamp <= now - week, id + ' has not been published for seven full days');
  }
}

if (import.meta.main) {
  const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
  const read = (path) => readFileSync(path, 'utf8');
  assert.ok(!existsSync('npm-shrinkwrap.json'), 'Only package-lock.json is supported');
  assert.equal(process.version, 'v24.20.0');
  assert.equal(run('npm', '--version'), '11.19.0');
  const expected = {
    'save-exact': true,
    'package-lock': true,
    'min-release-age': 7,
    'ignore-scripts': true,
    'strict-peer-deps': true,
    'allow-git': 'none',
    'allow-directory': 'none',
    'allow-file': 'none',
    'allow-remote': 'none',
    audit: true,
    'audit-level': 'high',
  };
  assert.equal(
    read('.npmrc'),
    Object.entries(expected)
      .map(([key, value]) => key + '=' + value + '\n')
      .join(''),
    'Review npm policy changes separately',
  );
  const config = JSON.parse(run('npm', 'config', 'list', '--json'));
  for (const [key, value] of Object.entries({
    ...expected,
    registry,
    before: null,
    'min-release-age-exclude': [],
  })) {
    assert.deepEqual(config[key], value, key);
  }
  const base = run('git', 'merge-base', process.argv[2] ?? 'HEAD', process.argv[3] ?? 'HEAD');
  await checkLock(
    JSON.parse(read('package.json')),
    JSON.parse(read('package-lock.json')),
    JSON.parse(run('git', 'show', base + ':package-lock.json')),
  );

  const cli = '.github/wrangler';
  const lock = cli + '/package-lock.json';
  assert.ok(!existsSync(cli + '/npm-shrinkwrap.json') && !existsSync(cli + '/.npmrc'));
  const { overrides, ...manifest } = JSON.parse(read(cli + '/package.json'));
  // Miniflare pins ws 8.23.1. Limit the patch to the deployment CLI.
  if (overrides) assert.deepEqual(overrides, { miniflare: { ws: '8.23.4' } });
  await checkLock(
    manifest,
    JSON.parse(read(lock)),
    run('git', 'ls-tree', base, '--', lock)
      ? JSON.parse(run('git', 'show', base + ':' + lock))
      : { lockfileVersion: 3, packages: { '': {} } },
  );
}
