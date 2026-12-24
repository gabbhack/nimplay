const scope = new URL('./', document.baseURI).href;
const script = scope + 'sw.js';

export async function offlineRegistration() {
  let registration;
  try {
    registration = await navigator.serviceWorker.getRegistration(scope);
  } catch {
    throw Error('Offline mode requires service workers on HTTPS or localhost.');
  }
  if (registration?.scope !== scope) return;
  if (registration.active && registration.active.scriptURL !== script) {
    throw Error('Another service worker controls this app.');
  }
  return registration;
}

export async function toggleOffline(registration) {
  if (registration?.active) {
    await registration.unregister();
    for (const key of await caches.keys()) {
      if (key.startsWith('nimplay-shell:' + scope + '|')) await caches.delete(key);
    }
    return;
  }
  registration = await navigator.serviceWorker.register(script);
  try {
    // ready never rejects, even if a failed download discards the worker.
    const worker = registration.active || registration.installing;
    await new Promise((resolve, reject) => {
      if (worker.state === 'activated') {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = (event) => (event.data ? resolve() : reject());
        worker.postMessage('restore', [port2]);
        return;
      }
      worker.onstatechange = () => {
        if (worker.state === 'activated') resolve();
        if (worker.state === 'redundant') reject();
      };
      worker.onstatechange();
    });
    return registration;
  } catch (error) {
    if (registration.active) await registration.unregister().catch(() => {});
    throw error;
  }
}
