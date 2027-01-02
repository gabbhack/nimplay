import assert from 'node:assert/strict';
import { unstable_dev } from 'wrangler';

const server = await unstable_dev('src/not-found.js', { local: true, logLevel: 'error' });
try {
  const catalog = await server.fetch('/compilers/index.json');
  assert.doesNotMatch(catalog.headers.get('cache-control') ?? '', /immutable/);
  const [nim] = await catalog.json();
  const path = '/artifacts/sha256/' + nim.files['nim.wasm'].sha256 + '/nim.wasm';
  const asset = await server.fetch(path, { method: 'HEAD' });
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  // An open pre-migration tab still requests the old URL after an eviction.
  const legacy = '/compilers/' + nim.id + '/nim.data?v=';
  const digest = nim.files['nim.data'].sha256;
  const redirect = await server.fetch(legacy + digest, { redirect: 'manual' });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('cache-control'), 'no-store');
  assert.equal(redirect.headers.get('location'), '/artifacts/sha256/' + digest + '/nim.data');
  const recovered = await server.fetch(redirect.headers.get('location'));
  assert.equal(recovered.status, 200);
  const bytes = await recovered.arrayBuffer();
  assert.equal(Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex'), digest);
  assert.equal((await server.fetch(legacy + 'invalid', { redirect: 'manual' })).status, 404);
  const missing = await server.fetch(path + '.missing');
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
} finally {
  await server.stop();
}
