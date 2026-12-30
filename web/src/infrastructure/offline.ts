import { record } from '../workers/requests.ts';
import { type Component, verifiedDownload } from './installations.ts';

const scope = new URL('./', document.baseURI).href;
const script = scope + 'sw.js';

function serviceWorkers() {
  try {
    return navigator.serviceWorker;
  } catch {
    // A sandboxed frame can deny access even to the getter.
    return undefined;
  }
}

export function requestOfflineWabt() {
  const worker = serviceWorkers()?.controller;
  if (worker?.scriptURL === script) worker.postMessage('wabt');
}

export function observeOfflineWabt(file: Component, url: string, signal: AbortSignal) {
  const service = serviceWorkers();
  service?.addEventListener(
    'message',
    ({ source, data }: MessageEvent<unknown>) => {
      if (source !== service.controller || service.controller?.scriptURL !== script) return;
      if (!record(data) || data.wabt !== url) return;
      // Only a new SRI-checked copy can clear an outstanding retry.
      if (data.saved === true) verifiedDownload(url);
      file.cached = data.cached === true;
      file.update();
    },
    { signal },
  );
  requestOfflineWabt();
}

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

export async function toggleOffline(remove: boolean) {
  const current = await offlineRegistration();
  if (remove) {
    const worker = current?.active;
    await current?.unregister();
    for (const key of await caches.keys()) {
      if (key.startsWith('nimplay-shell:' + scope + '|')) await caches.delete(key);
    }
    if (worker && worker.state !== 'redundant') worker.postMessage('removed');
    return;
  }
  // Another tab may have enabled offline mode while the dialog was open.
  if (current?.active) return;
  const registration = await navigator.serviceWorker.register(script);
  try {
    // ready never rejects, even if a failed download discards the worker.
    const worker = registration.active || registration.installing;
    if (!worker) throw Error('Offline worker unavailable.');
    await new Promise<void>((resolve, reject) => {
      if (worker.state === 'activated') {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = (event: MessageEvent<unknown>) =>
          event.data === true ? resolve() : reject(Error('Offline copy failed.'));
        worker.postMessage('restore', [port2]);
        return;
      }
      const check = () => {
        if (worker.state === 'activated') resolve();
        if (worker.state === 'redundant') reject(Error('Offline worker unavailable.'));
      };
      worker.onstatechange = check;
      check();
    });
  } catch (error) {
    if (registration.active) await registration.unregister().catch(() => {});
    throw error;
  }
}
