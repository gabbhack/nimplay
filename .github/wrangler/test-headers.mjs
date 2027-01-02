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
  const missing = await server.fetch(path + '.missing');
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
} finally {
  await server.stop();
}
