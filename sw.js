const revision = "4d404fe298ca2e7f261d12d365c268f84747ddfd6dcec5fbe42cab6cbcb84509";
const files = {
  "assets/app.js": "sha256-Yw+XLJOp4Xr4w/K9imCQCJMdyo1Jzg9QrPOtIbDMiRs=",
  "assets/commands.css": "sha256-0Yc6LmG10i/RlYZi3BKYjxGA0PYLdJDsG9Qf70jW+VQ=",
  "assets/commands.js": "sha256-10B1er8V2Zzqt+0JnYEk3LM+ff2yBn1kGcayxrH999A=",
  "assets/compilers.js": "sha256-azISgtZiQOlKVrpmL7e87bo8ROrM/cUasieamQWDaKE=",
  "assets/diff.css": "sha256-s+nw497oP38GMhaWUzIVGwFUS8LYoSj9cd6Q8ENFROc=",
  "assets/diff.js": "sha256-rHxRjI3RZCt+Ae6WcVfXnhMZi1Xp9hyR/elccfykPJQ=",
  "assets/editor.js": "sha256-6rr4OTOLi3MPy39smeG9iJlresPuGzAzGgHWV68edJU=",
  "assets/examples.css": "sha256-7vnISbt7ZXvVOXAGYXONlxwlCyiVC87rMtta2SgB6as=",
  "assets/examples.js": "sha256-p4seRdkhmsy+fnFFhrJgGBgtLqf2szBeofX6joWtu0I=",
  "assets/flags.js": "sha256-yFiqJnCQJa/SAdv2tY2uhSqXlbQZdGjtN0+mxCDlcpM=",
  "assets/format-worker.js": "sha256-z42C7XJmGElhHykmEHqlnaNS/90mYaB3ir/fQEBJQHQ=",
  "assets/format.js": "sha256-/S8ueGk90PIlATaE9RwUi+WJaa5KE9vKUH8OXnLhd4g=",
  "assets/highlight.js": "sha256-mj/bezjerU+HwvWmLjGPMXEtQ+k2b2e4baS/mAGvXxs=",
  "assets/linux.js": "sha256-8uZmnvdLUhoyX4kp38nDK0eB94fVTEhm6jjNEAYCpNc=",
  "assets/logo.svg": "sha256-VAdzz10Bvhx5pYZ/MU+Hx08/v/M7xHTj14+1K7fRUFQ=",
  "assets/logo_bw.png": "sha256-mPOJYd2o3n3YtpxKFEJiKXlIFShqqiqdMUweb9jCZ4U=",
  "assets/navigation.css": "sha256-964QJa9/TufLY2TL1+aMWJpjG9g+5rVaVO18VNSSlEE=",
  "assets/navigation.js": "sha256-v1t9TJpaDrH6R1Ix3yutYkkIgWKvQNmw/uwoL88Hf9Y=",
  "assets/offline.js": "sha256-W4CE+N3z9FazPr4UfXW/cDLa5JXU06XZeykelA2pBXw=",
  "assets/package-files.js": "sha256-hLsz9nBDV9doiI8xs4tf/iqNcd3oYpi40W7ezSgQFp8=",
  "assets/package-manager.js": "sha256-whN3GW4Cv3oc2RlVxPki99SxI8mMrP45NrYfdnrgjp4=",
  "assets/packages.js": "sha256-UqnciJwDmBhES2MbD1/KhQwwHV2ycQzaNlRd7pbDhO4=",
  "assets/project.js": "sha256-aUD0WIKBrUFnYtjneQql9gpufIRYnq4IzeMm5dwxGMw=",
  "assets/projects.css": "sha256-cbj0R1Xuv/AaOMtT5fxQIPfNDwv8x0mderQytJT49H4=",
  "assets/projects.js": "sha256-7x8gEPNUtNWvQwQ6ehZmXM1abT1El+Wsefrd0sVXOcw=",
  "assets/regression.css": "sha256-SMtGGuucyaXk2hieuLZQ05DU/F3Xhigyrq76UKpho6g=",
  "assets/regression.js": "sha256-ocL+MdiIQDZUxssP1dGDCDyC+ysuqx7lvByPdze+zN8=",
  "assets/runtime.css": "sha256-UzYrSHwzKJ12OuzjIqNBsbpu3w6CbE9pP1jZmrLMccw=",
  "assets/runtime.js": "sha256-jRplNRN/zgnsdrZibu/963d68bpmjcAvRxvkOuM2Lkc=",
  "assets/share.js": "sha256-ZlUwaglk13ssmPMsD9urc3TbXDy0mvpx9lcF9rqM+QA=",
  "assets/styles.css": "sha256-njD0Z6+c0/4IK/xB0OAc8c8fNwrqV8PaEAi2SBlB/nc=",
  "assets/worker.js": "sha256-Op1ZxD+sIegvsgn99n+rNn5xmWKwG/Op+qkI8NShQQ4=",
  "codemirror/lib/codemirror.css": "sha256-o/v/5fOniPHMAww4EAIfRBFV0SeoqksPrY0Yq5x+wSM=",
  "codemirror/lib/codemirror.js": "sha256-MPeU9kCKQXIWqWPyrop9zKnUxogpSMNJLDaDesSXruA=",
  "codemirror/mode/nim/nim.js": "sha256-+AlplApO/LtUI3OIUtBwmIG1hyFWeCiZ2Se95ki8mug=",
  "compilers/fflate.js": "sha256-t8pEULGVWaHVDrOBrc7pS4JElnS+TNF3idm+un5hIqE=",
  "compilers/index.json": "sha256-iS8eadden51IcUBFf6qXl5Px9tpoxFIPt4kty1m91do=",
  "compilers/wabt/wabt.js": "sha256-zs8Gq1xlw7fAW6/mAbu6YaReSTmInFxRNR6IF6wG9I0=",
  "examples/basics/index.js": "sha256-sMA7WCFrf1D1pe5rL8xw45rkhTurMzC6zMMQlBfoo9Y=",
  "examples/generics/index.js": "sha256-nip0E/Gu3de0LI+ziYq2GxEer+K45F/wLcU6+nsvb10=",
  "examples/index.js": "sha256-HS5sGBqsb4a8tu0ZQ5+TklX+5/mW8p2J/25GdM4XxIg=",
  "examples/linux/graphics.js": "sha256-aodfUVpkBSvKoNkyxLOnVhESd34H/mGXHWwY7fgZvCA=",
  "examples/linux/index.js": "sha256-/+JE3DPUx98K428H1TerORfDt55fEy0lXq3cnkQpIb4=",
  "examples/linux/studio.js": "sha256-fJ2X0yrHLFqjPyaOc1LmaCNfkJVDZW3kRqAthzpnn6M=",
  "examples/macros/index.js": "sha256-reDhdjt52WXef8Qj8ZMtaZlXqt548VCk6Le/IZDMHlc=",
  "examples/memory-management/index.js": "sha256-BD3MZ7LiOyhjFY0uRzLFGy/2VKmB/2POyT+xS88widY=",
  "examples/metaprogramming/index.js": "sha256-hKmoh+NPVsBsGY3q/alMMcKrHALfuNvreklqJM4iqNQ=",
  "examples/nimony/compare.js": "sha256-O001R9/B+UfEujwIE0BWxyjkxnRCs1cuc2+0sU/AMAc=",
  "examples/nimony/index.js": "sha256-UdGJpL3N9NmBoIi3gPfaJgIbMrwMV7sKZVi0mQD6Esk=",
  "examples/packages/index.js": "sha256-cdtJLTzmbPk/2r+BmHWsTPgW0FhMhdh1O15ASvkWF0o=",
  "examples/wasm/index.js": "sha256-Pe3XFEmItp+CW/TgHVTqv3bezMwMw6LeX6pF3Q65UuE=",
  "index.html": "sha256-zsdJI6DGi0WZ7UsI/fVBq0wKFpnlDJhgZygNW/P/BG8=",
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
