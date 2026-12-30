// The build supplies the file digests and revision for one complete release.
const scope = self.registration.scope;
const prefix = 'nimplay-shell:' + scope + '|';
const cacheName = prefix + revision;
const wabtPath = 'compilers/wabt/wabt.js';
const wabt = externalWabt ?? { url: scope + wabtPath, integrity: files[wabtPath] };

function wabtRequest() {
  return new Request(wabt.url, {
    integrity: wabt.integrity,
    cache: 'reload',
    mode: 'cors',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
  });
}

async function save() {
  const requests = Object.entries(files).map(
    ([path, integrity]) => new Request(scope + path, { integrity, cache: 'reload' }),
  );
  if (externalWabt) requests.push(wabtRequest());
  const cache = await caches.open(cacheName);
  await cache.addAll(requests);
}

// Only the active worker knows which shell it serves while an upgrade waits.
async function reportWabt(saved, client) {
  const cached = saved || (await caches.match(wabt.url, { cacheName }))?.ok === true;
  const tabs = client ? [client] : await self.clients.matchAll();
  for (const tab of tabs) tab.postMessage({ wabt: wabt.url, cached, saved });
}

async function repairWabt() {
  const request = wabtRequest();
  const response = await fetch(request);
  try {
    // A tab can still be controlled after the user disables offline mode.
    if (response.status === 200 && (await caches.has(cacheName))) {
      const cache = await caches.open(cacheName);
      await cache.put(request, response.clone());
      await reportWabt(true);
    }
  } catch {
    // A full cache must not prevent this run from using the verified response.
  }
  return response;
}

self.addEventListener('install', (event) => event.waitUntil(save()));

// Re-registering before a reload can revive the old worker without installing.
self.addEventListener('message', (event) => {
  const [reply] = event.ports;
  if (event.data === 'wabt') event.waitUntil(reportWabt(false, event.source));
  if (event.data === 'removed') event.waitUntil(reportWabt(false));
  if (event.data === 'restore' && reply) {
    event.waitUntil(
      save()
        .then(() => reportWabt(true))
        .then(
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
      await reportWabt(true);
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.url === wabt.url && request.cache === 'reload') {
    event.respondWith(repairWabt());
    return;
  }
  if (request.url === wabt.url) {
    event.respondWith(caches.match(request, { cacheName }).then((hit) => (hit?.ok ? hit : repairWabt())));
    return;
  }
  if (!request.url.startsWith(scope)) return;
  const path = request.url.slice(scope.length).split(/[?#]/, 1)[0] || 'index.html';
  // Compiler downloads and the formatter manage their own verified caches.
  if (!Object.hasOwn(files, path)) return;
  event.respondWith(caches.match(scope + path, { cacheName }).then((hit) => hit || fetch(request)));
});
