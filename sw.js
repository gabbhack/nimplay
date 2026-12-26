const revision = "7b91d33781e0b62a1f3f374893bfc66ca9c19aa0a11533e502b524594813e584";
const files = {
  "assets/format-worker-B02zmzcc.js": "sha256-ktkZKS3VrjULYwdp088tbiFZ88+n/+WHbkhEcu/Vs/E=",
  "assets/index-C_Dn8Rd2.js": "sha256-xX3M/DZHBI/CpUhXMig7D9RqJH8A333xyR89OLzU25k=",
  "assets/index-pFjxeV4Q.css": "sha256-pQpUJ5U2zeIQKXzQbGEdjDO2K/GSibnTckVhAUxNagU=",
  "assets/logo.svg": "sha256-VAdzz10Bvhx5pYZ/MU+Hx08/v/M7xHTj14+1K7fRUFQ=",
  "assets/logo_bw.png": "sha256-mPOJYd2o3n3YtpxKFEJiKXlIFShqqiqdMUweb9jCZ4U=",
  "assets/share-v1-5LzPe2Y8.js": "sha256-4w5o+W/kpXmaVnG4SM+gjTEQzpU0Aq8KX4hjwY6uIYE=",
  "assets/worker-DGNv86qa.js": "sha256-xhgfxJouIT+ZEXZaKLNmHwD/Bg1rCAcJKLQQ7q6wFec=",
  "assets/workspace-8tRz8EOX.js": "sha256-kjeAOHuaZvrZmRKCn3/f52FHERX6OGTsFtF0PM1oeg0=",
  "codemirror/lib/codemirror.css": "sha256-lgNzTerrLvE+CLNm4/unIBGiwxrvEQHY8qcolXWsIUA=",
  "codemirror/lib/codemirror.js": "sha256-Eamre4U8hFACuR364NorpTUlQS44UTft+4JU/y+a8m8=",
  "codemirror/mode/nim/nim.js": "sha256-O1Qx9ry2U76jN1VXKy34bOW0S9bonmjQCT5PmTDGLv0=",
  "compilers/fflate.js": "sha256-RzhppE0Lxm1BsIEva9gKeZeWDcW5eizVb+fgkGDX5Jo=",
  "compilers/index.json": "sha256-m0fFEb1haUsnsRUTmHPlCAKhUK/yW1GlUBLCyRNMVMk=",
  "compilers/wabt/wabt.js": "sha256-zs8Gq1xlw7fAW6/mAbu6YaReSTmInFxRNR6IF6wG9I0=",
  "index.html": "sha256-3eU0f1zDZlHt1C8GUCZg6si9KHBn309Jcd50UIWYMdk=",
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
