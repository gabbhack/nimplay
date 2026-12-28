const revision = "f587295cc2cc69ea510ab2868479e7cc8f2000ce205baf45e8f28447b4a827e2";
const files = {
  "assets/format-worker-B02zmzcc.js": "sha256-ktkZKS3VrjULYwdp088tbiFZ88+n/+WHbkhEcu/Vs/E=",
  "assets/index-CEWb6MnO.js": "sha256-0FC6uWiEceSpw2sZ4dKLMrE645gskKK0LmjGcPTbLWQ=",
  "assets/index-DgqO2yLo.css": "sha256-mV4KqM6p7iSuzOl4B+HdvX1BN5ttye9E3v5QGHtx1S8=",
  "assets/logo.svg": "sha256-VAdzz10Bvhx5pYZ/MU+Hx08/v/M7xHTj14+1K7fRUFQ=",
  "assets/logo_bw.png": "sha256-mPOJYd2o3n3YtpxKFEJiKXlIFShqqiqdMUweb9jCZ4U=",
  "assets/share-v1-5LzPe2Y8.js": "sha256-4w5o+W/kpXmaVnG4SM+gjTEQzpU0Aq8KX4hjwY6uIYE=",
  "assets/worker-DPPWCvF2.js": "sha256-3iHOBWuuv0uedHebI8xEVMJ38fdhe8ZwzEhiKZVoMMA=",
  "assets/workspace-BuzSv0Gg.js": "sha256-PVE2aZ2QfvR2c2tu+sozRHg8g9Va4/CrKcxN5761FkI=",
  "codemirror/lib/codemirror.css": "sha256-lgNzTerrLvE+CLNm4/unIBGiwxrvEQHY8qcolXWsIUA=",
  "codemirror/lib/codemirror.js": "sha256-Eamre4U8hFACuR364NorpTUlQS44UTft+4JU/y+a8m8=",
  "codemirror/mode/nim/nim.js": "sha256-O1Qx9ry2U76jN1VXKy34bOW0S9bonmjQCT5PmTDGLv0=",
  "compilers/fflate.js": "sha256-RzhppE0Lxm1BsIEva9gKeZeWDcW5eizVb+fgkGDX5Jo=",
  "compilers/index.json": "sha256-jq6Hfm7FHX79lpcvXd5rXyxZHlAWI2apIQ8ygjWmRRU=",
  "compilers/wabt/wabt.js": "sha256-zs8Gq1xlw7fAW6/mAbu6YaReSTmInFxRNR6IF6wG9I0=",
  "index.html": "sha256-op7Gd7tAGCXcOO8sfNArHB9ufH/iAAhojsiXDrkFt9s=",
  "manifest.webmanifest": "sha256-U0DBcDbZ1r+qy8LB3HdF6i9Azoe61236iMYD5//b2Pg="
};
// The build supplies the file digests and revision for one complete release.
const scope = self.registration.scope;
const prefix = 'nimplay-shell:' + scope + '|';
const cacheName = prefix + revision;

async function save() {
  const requests = Object.entries(files).map(
    ([path, integrity]) => new Request(scope + path, { integrity, cache: 'reload' }),
  );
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
  if (request.method !== 'GET' || !request.url.startsWith(scope)) return;
  const path = request.url.slice(scope.length).split(/[?#]/, 1)[0] || 'index.html';
  // Compiler downloads and the formatter manage their own verified caches.
  if (!Object.hasOwn(files, path)) return;
  event.respondWith(caches.match(scope + path, { cacheName }).then((hit) => hit || fetch(request)));
});
