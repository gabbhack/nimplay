// The build supplies the file digests and revision for one complete release.
const scope = self.registration.scope;
const prefix = 'nimplay-shell:' + scope + '|';
const cacheName = prefix + revision;

async function save() {
  const requests = Object.entries(files).map(
    ([path, integrity]) => new Request(scope + path, { integrity, cache: 'reload' }),
  );
  if (externalWabt) {
    requests.push(
      new Request(externalWabt.url, {
        integrity: externalWabt.integrity,
        mode: 'cors',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
      }),
    );
  }
  const cache = await caches.open(cacheName);
  await cache.addAll(requests);
}

self.addEventListener('install', (event) => event.waitUntil(save()));

// Re-registering before a reload can revive the old worker without installing.
self.addEventListener('message', (event) => {
  const [reply] = event.ports;
  if (event.data === 'restore' && reply) {
    event.waitUntil(
      save().then(
        () => reply.postMessage(true),
        () => reply.postMessage(false),
      ),
    );
  }
});

// Let open tabs finish with the previous release before pruning its shell.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.url === externalWabt?.url) {
    if (request.cache !== 'reload')
      event.respondWith(caches.match(request, { cacheName }).then((hit) => hit || fetch(request)));
    return;
  }
  if (!request.url.startsWith(scope)) return;
  const path = request.url.slice(scope.length).split(/[?#]/, 1)[0] || 'index.html';
  // Compiler downloads and the formatter manage their own verified caches.
  if (!Object.hasOwn(files, path) || (path === 'compilers/wabt/wabt.js' && request.cache === 'reload'))
    return;
  event.respondWith(caches.match(scope + path, { cacheName }).then((hit) => hit || fetch(request)));
});
