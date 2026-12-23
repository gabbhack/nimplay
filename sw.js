const revision = "7ca342d3783e4702426a7bb024bd3f7cd2505e84cb7e8b49f1a9a6bbf0884b2b";
const files = {
  "assets/app.js": "sha256-36MWlPjM7lbyyu6Yp6UP6Z+JCUqMM3h5nHaZUD3IF2s=",
  "assets/commands.css": "sha256-0Yc6LmG10i/RlYZi3BKYjxGA0PYLdJDsG9Qf70jW+VQ=",
  "assets/commands.js": "sha256-10B1er8V2Zzqt+0JnYEk3LM+ff2yBn1kGcayxrH999A=",
  "assets/compilers.js": "sha256-9DE5eqB1doPdmKumaiOiIvP4bjiVLlViE31tN6J5Qks=",
  "assets/diff.css": "sha256-s+nw497oP38GMhaWUzIVGwFUS8LYoSj9cd6Q8ENFROc=",
  "assets/diff.js": "sha256-rHxRjI3RZCt+Ae6WcVfXnhMZi1Xp9hyR/elccfykPJQ=",
  "assets/editor.js": "sha256-Evkh4yR6bZnYQqARceRET7Lf1rF7h/NvqUvk5T8EA2c=",
  "assets/examples.css": "sha256-7vnISbt7ZXvVOXAGYXONlxwlCyiVC87rMtta2SgB6as=",
  "assets/examples.js": "sha256-osiXy32MBdXXeo32uVePbnoA6TwKdZo9XUh8FAV8sJo=",
  "assets/flags.js": "sha256-yFiqJnCQJa/SAdv2tY2uhSqXlbQZdGjtN0+mxCDlcpM=",
  "assets/format-worker.js": "sha256-z42C7XJmGElhHykmEHqlnaNS/90mYaB3ir/fQEBJQHQ=",
  "assets/format.js": "sha256-/S8ueGk90PIlATaE9RwUi+WJaa5KE9vKUH8OXnLhd4g=",
  "assets/highlight.js": "sha256-mj/bezjerU+HwvWmLjGPMXEtQ+k2b2e4baS/mAGvXxs=",
  "assets/logo.svg": "sha256-VAdzz10Bvhx5pYZ/MU+Hx08/v/M7xHTj14+1K7fRUFQ=",
  "assets/logo_bw.png": "sha256-mPOJYd2o3n3YtpxKFEJiKXlIFShqqiqdMUweb9jCZ4U=",
  "assets/navigation.css": "sha256-964QJa9/TufLY2TL1+aMWJpjG9g+5rVaVO18VNSSlEE=",
  "assets/navigation.js": "sha256-d1kfp/6jMOYM3rWy31wsOxQFJdCg5SaMeuOHARHwUDc=",
  "assets/offline.js": "sha256-W4CE+N3z9FazPr4UfXW/cDLa5JXU06XZeykelA2pBXw=",
  "assets/package-manager.js": "sha256-KyTDubmgtmaE84mHXYPm7Bn8rkqvdlPmkhio03xtq/I=",
  "assets/packages.js": "sha256-f9T47UFBE9/zWKHW/dYjsTCIvcBS52u4a7sn0u8RlsE=",
  "assets/project.js": "sha256-aUD0WIKBrUFnYtjneQql9gpufIRYnq4IzeMm5dwxGMw=",
  "assets/projects.css": "sha256-cbj0R1Xuv/AaOMtT5fxQIPfNDwv8x0mderQytJT49H4=",
  "assets/projects.js": "sha256-7x8gEPNUtNWvQwQ6ehZmXM1abT1El+Wsefrd0sVXOcw=",
  "assets/regression.css": "sha256-SMtGGuucyaXk2hieuLZQ05DU/F3Xhigyrq76UKpho6g=",
  "assets/regression.js": "sha256-MPVavJ9uhBkgIKcwmJLjobo89pQH33BgPwA1F2zDOig=",
  "assets/runtime.css": "sha256-ZYl5HkEitNap3qvOIDg5GRyXYdbqrvI+mFR2OD+Ts9Y=",
  "assets/runtime.js": "sha256-4Kj+LpgNgs3foOG2r+Jgh3jNqN/ywCT/s0jZ0c2pHyw=",
  "assets/share.js": "sha256-Fgr5RMHRk27edoDZCnfu1tJE2HpVFGfuSXOIbJBuKFw=",
  "assets/styles.css": "sha256-gN8I+s4NF+nicFSqGSbSRAlyI1PHuzK9xPftQMTfInc=",
  "assets/worker.js": "sha256-1zG/apZCvg8OAF/+NvSgTkpWoKchbp08n/sl9u+28Jo=",
  "codemirror/lib/codemirror.css": "sha256-o/v/5fOniPHMAww4EAIfRBFV0SeoqksPrY0Yq5x+wSM=",
  "codemirror/lib/codemirror.js": "sha256-MPeU9kCKQXIWqWPyrop9zKnUxogpSMNJLDaDesSXruA=",
  "codemirror/mode/nim/nim.js": "sha256-+AlplApO/LtUI3OIUtBwmIG1hyFWeCiZ2Se95ki8mug=",
  "compilers/fflate.js": "sha256-t8pEULGVWaHVDrOBrc7pS4JElnS+TNF3idm+un5hIqE=",
  "compilers/index.json": "sha256-V+mimaiucxMxrnsPQrPfKMO8SY0nEKAYZbmUK0yKswY=",
  "compilers/wabt/wabt.js": "sha256-zs8Gq1xlw7fAW6/mAbu6YaReSTmInFxRNR6IF6wG9I0=",
  "examples/basics/index.js": "sha256-sMA7WCFrf1D1pe5rL8xw45rkhTurMzC6zMMQlBfoo9Y=",
  "examples/generics/index.js": "sha256-nip0E/Gu3de0LI+ziYq2GxEer+K45F/wLcU6+nsvb10=",
  "examples/index.js": "sha256-YyH5+PAuctCD+zsjcZ4L2wtxgarWqOS2kfXeMmTPoHw=",
  "examples/macros/index.js": "sha256-reDhdjt52WXef8Qj8ZMtaZlXqt548VCk6Le/IZDMHlc=",
  "examples/memory-management/index.js": "sha256-BD3MZ7LiOyhjFY0uRzLFGy/2VKmB/2POyT+xS88widY=",
  "examples/metaprogramming/index.js": "sha256-hKmoh+NPVsBsGY3q/alMMcKrHALfuNvreklqJM4iqNQ=",
  "examples/nimony/compare.js": "sha256-O001R9/B+UfEujwIE0BWxyjkxnRCs1cuc2+0sU/AMAc=",
  "examples/nimony/index.js": "sha256-UdGJpL3N9NmBoIi3gPfaJgIbMrwMV7sKZVi0mQD6Esk=",
  "examples/packages/index.js": "sha256-cdtJLTzmbPk/2r+BmHWsTPgW0FhMhdh1O15ASvkWF0o=",
  "examples/wasm/index.js": "sha256-NfzJB4Bvsjhz7SLFH8xjZgng7j8TSczxek1SiW38Ej0=",
  "index.html": "sha256-5V4Yjb2Ndgp2HNKmzDEVgoxQ8cauMTuVr/vdJ0a2xMU=",
  "manifest.webmanifest": "sha256-zro0zOXj2UzhpPov0FFJL2T33kL6ioJgMvETGMTc5TM="
};
// The build supplies the file digests and revision for one complete release.
const scope = self.registration.scope;
const prefix = 'nimplay-shell:' + scope + '|';
const cacheName = prefix + revision;

async function save() {
  const requests = Object.entries(files).map(([path, integrity]) =>
    new Request(scope + path, { integrity, cache: 'reload' }));
  const cache = await caches.open(cacheName);
  await cache.addAll(requests);
}

self.addEventListener('install', event => event.waitUntil(save()));

// Re-registering before a reload can revive the old worker without installing.
self.addEventListener('message', event => {
  const [reply] = event.ports;
  if (event.data === 'restore' && reply) {
    event.waitUntil(save().then(() => reply.postMessage(true), () => reply.postMessage(false)));
  }
});

// Let open tabs finish with the previous release before pruning its shell.
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(scope)) return;
  const path = request.url.slice(scope.length).split(/[?#]/, 1)[0] || 'index.html';
  // Compiler downloads and the formatter manage their own verified caches.
  if (!Object.hasOwn(files, path)) return;
  event.respondWith(caches.match(scope + path, { cacheName }).then(hit => hit || fetch(request)));
});
