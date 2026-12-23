export async function initOffline() {
  const button = document.querySelector('#offline');
  const status = document.querySelector('#offline-status');
  const scope = new URL('../', import.meta.url).href;
  const script = scope + 'sw.js';
  let registration;

  function display() {
    button.disabled = false;
    button.textContent = registration?.active ? 'Disable offline' : 'Enable offline';
    status.textContent = registration?.active ? 'App saved. Download compilers separately.' :
      'Save the app for offline use.';
  }

  button.disabled = true;
  try {
    registration = await navigator.serviceWorker.getRegistration(scope);
    if (registration?.scope !== scope) registration = undefined;
    if (registration?.active && registration.active.scriptURL !== script) {
      status.textContent = 'Another service worker controls this app.';
      return;
    }
  } catch {
    status.textContent = 'Offline mode requires service workers on HTTPS or localhost.';
    return;
  }
  display();
  button.onclick = async () => {
    button.disabled = true;
    const remove = !!registration?.active;
    status.textContent = remove ? 'Removing offline copy…' : 'Saving app…';
    try {
      if (remove) {
        await registration.unregister();
        registration = undefined;
        for (const key of await caches.keys()) {
          if (key.startsWith('nimplay-shell:' + scope + '|')) await caches.delete(key);
        }
      } else {
        registration = await navigator.serviceWorker.register(script);
        // ready never rejects, even if a failed download discards the worker.
        const worker = registration.active || registration.installing;
        await new Promise((resolve, reject) => {
          if (worker.state === 'activated') {
            const { port1, port2 } = new MessageChannel();
            port1.onmessage = event => event.data ? resolve() : reject();
            worker.postMessage('restore', [port2]);
            return;
          }
          worker.onstatechange = () => {
            if (worker.state === 'activated') resolve();
            if (worker.state === 'redundant') reject();
          };
          worker.onstatechange();
        });
      }
      display();
    } catch {
      if (!remove && registration?.active) {
        await registration.unregister().catch(() => {});
        registration = undefined;
      }
      display();
      status.textContent = remove ? 'Could not remove offline copy.' : 'Could not save app. Reconnect and retry.';
    }
  };
}
