import { readSdkCatalog } from '../infrastructure/catalog.ts';
import { artifactBase } from '../sdk/contract.ts';
import { artifacts, script, src } from '../sdk/script.ts';
import { createNim } from '../sdk/v1.ts';
import type { Nim } from '../sdk/types.ts';
import { observeBlocks } from './blocks.ts';
import { prepared } from './precompiled.ts';
import { attach } from './controller.ts';

declare const __NIMPLAY_CATALOG__: unknown;
declare const __NIMPLAY_DEFAULT_VERSION__: string;
declare const __NIMPLAY_PLAYGROUND_BASE__: string;

function install() {
  const owner = Symbol.for('nimplay.embed.owner');
  if (!script || Object.hasOwn(document, owner)) return;
  const auto = script.getAttribute('data-auto') ?? 'true';
  if (auto !== 'true' && auto !== 'false') return;
  const version = script.getAttribute('data-version') ?? __NIMPLAY_DEFAULT_VERSION__;
  try {
    artifactBase(src, artifacts);
  } catch {
    return;
  }
  const entries = new Map(readSdkCatalog(__NIMPLAY_CATALOG__).map((entry) => [entry.version, entry]));
  const fast = prepared(script);
  Object.defineProperty(document, owner, { value: true });

  const clients = new Map<string, Nim>();
  function client(version: string) {
    let nim = clients.get(version);
    if (!nim) {
      nim = createNim({ version });
      clients.set(version, nim);
    }
    return nim;
  }

  const active = new Set<() => void>();
  function start() {
    const reconcile = observeBlocks(
      auto === 'true',
      (block) => attach(block, entries.get(block.version), __NIMPLAY_PLAYGROUND_BASE__, client, active, fast),
      version,
    );
    window.addEventListener('pageshow', reconcile);
    window.addEventListener('pagehide', (event) => {
      for (const stop of active) stop();
      if (!event.persisted) {
        for (const nim of clients.values()) nim.dispose();
        clients.clear();
      }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}

install();
