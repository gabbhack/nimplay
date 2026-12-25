const revision = "55ec19e7d3c212547670f4eb85a940683ae87946ce65ed73720a7bd9effd072c";
const files = {
  "assets/format-worker-B02zmzcc.js": "sha256-ktkZKS3VrjULYwdp088tbiFZ88+n/+WHbkhEcu/Vs/E=",
  "assets/index-BCMD3LEO.css": "sha256-fddH8ZsnVKhv4PskLUQreMCP3nsxKz4z6qizlZbzVGc=",
  "assets/index-DEzXXsyU.js": "sha256-PbAUfRLcmy+2PEg85gUFph41akyHbYZTqSqeiKAef78=",
  "assets/logo.svg": "sha256-VAdzz10Bvhx5pYZ/MU+Hx08/v/M7xHTj14+1K7fRUFQ=",
  "assets/logo_bw.png": "sha256-mPOJYd2o3n3YtpxKFEJiKXlIFShqqiqdMUweb9jCZ4U=",
  "assets/worker-DGNv86qa.js": "sha256-xhgfxJouIT+ZEXZaKLNmHwD/Bg1rCAcJKLQQ7q6wFec=",
  "assets/workspace-C8D5KOOy.js": "sha256-63UMqq9WQgOO4Q5Oy20cM6PFcWFqQLFVY7CkGxXSwtI=",
  "codemirror/lib/codemirror.css": "sha256-lgNzTerrLvE+CLNm4/unIBGiwxrvEQHY8qcolXWsIUA=",
  "codemirror/lib/codemirror.js": "sha256-Eamre4U8hFACuR364NorpTUlQS44UTft+4JU/y+a8m8=",
  "codemirror/mode/nim/nim.js": "sha256-O1Qx9ry2U76jN1VXKy34bOW0S9bonmjQCT5PmTDGLv0=",
  "compilers/fflate.js": "sha256-T8qkOMDBEtZDQRtws5v33j/OYUmThUWLbog9Dq9Wl7g=",
  "compilers/index.json": "sha256-RM4x0Fz8FwyUPfnCED1cK5H79LkD33wd1bqm6j1UVBo=",
  "compilers/wabt/wabt.js": "sha256-zs8Gq1xlw7fAW6/mAbu6YaReSTmInFxRNR6IF6wG9I0=",
  "index.html": "sha256-+TpIbb6SiP2Knlirtjnp/VS2SOrgMnOxgMPwGpW2kaQ=",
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
