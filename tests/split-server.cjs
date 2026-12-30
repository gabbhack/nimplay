const { createServer } = require('node:http');
const { once } = require('node:events');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { constants, gzipSync } = require('node:zlib');
const assert = require('node:assert/strict');

async function startObjects(
  { artifactBase: base, artifacts } = JSON.parse(readFileSync('build/inventory.json')),
) {
  const { protocol, hostname, port, pathname } = new URL(base);
  assert.equal(protocol, 'http:');
  assert.equal(hostname, '127.0.0.1');
  assert.ok(port && pathname.endsWith('/artifacts/sha256/'));
  const seen = [];
  const server = createServer((req, res) => {
    const key = req.url.slice(pathname.length);
    const path = 'artifacts/sha256/' + key;
    const name = req.url.split('/').at(-1);
    seen.push({ path, name, headers: req.headers, method: req.method });
    if (server.fault?.name !== name || server.fault.type !== 'cors')
      res.setHeader('Access-Control-Allow-Origin', '*');
    if (!req.url.startsWith(pathname) || !/^[0-9a-f]{64}\/[\w.-]+$/.test(key))
      return res.writeHead(404).end();
    const file = ['build/objects', 'build/previous-objects'].map((root) => join(root, path)).find(existsSync);
    if (!file) return res.writeHead(404).end();
    let body = readFileSync(file);
    if (server.fault?.name === name) {
      switch (server.fault.type) {
        case 'cached-404':
          return res.writeHead(404, { 'Cache-Control': 'public, max-age=3600' }).end();
        case '404':
          return res.writeHead(404).end();
        case 'redirect':
          return res
            .writeHead(301, { Location: '/unexpected', 'Cache-Control': 'public, max-age=3600' })
            .end();
        case 'corrupt':
          body[0] ^= 1;
          break;
        case 'gzip':
          // A valid prefix followed by an invalid DEFLATE block fails while reading HTTP 200.
          res.setHeader('Content-Encoding', 'gzip');
          body = Buffer.concat([gzipSync(body, { finishFlush: constants.Z_SYNC_FLUSH }), Buffer.from([7])]);
          break;
        case 'long':
          body = Buffer.concat([body, Buffer.alloc(1)]);
          break;
        case 'hold':
          return server.fault.hold.resolve(() => res.end(body));
      }
    }
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.end(body);
  });
  server.listen(Number(port), hostname);
  await once(server, 'listening');
  return {
    base: 'http://' + hostname + ':' + server.address().port + pathname,
    seen,
    artifacts,
    clear() {
      server.fault = undefined;
    },
    fail(name, type) {
      const hold = Promise.withResolvers();
      server.fault = { name, type, hold };
      return hold.promise;
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

module.exports = { startObjects };
