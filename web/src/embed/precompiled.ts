import { waitFor } from '../application/abort.ts';
import { scheduler } from '../application/run-job.ts';
import type { CompilerSpec } from '../domain/compiler.ts';
import { sha256 } from '../domain/digest.ts';
import { exampleId, indexPin, maxWasmBytes, readIndex, toolchainSha256 } from '../domain/prepared.ts';
import { readVerified } from '../infrastructure/artifacts.ts';
import { WorkerClient, WorkerTimeoutError } from '../infrastructure/worker-client.ts';
import { isReply, type WorkerResult } from '../infrastructure/worker-replies.ts';
import { NimPlayError, publicResult } from '../sdk/contract.ts';
import type { Progress } from '../sdk/types.ts';
import { protocol, type RuntimeRequest } from '../workers/protocol.ts';

declare const __NIMPLAY_RUNTIME__: string;

interface Transfer {
  request: AbortController;
  consumers: number;
  data: Promise<ArrayBuffer>;
}

function unavailable() {
  return new NimPlayError(
    'INTEGRITY',
    'Cannot verify or start the prepared program. No compiler was downloaded.',
  );
}

export function prepared(script: HTMLScriptElement) {
  let pin;
  try {
    pin = indexPin(
      location.origin,
      script.getAttribute('data-examples'),
      script.getAttribute('data-index-sha256'),
      script.getAttribute('data-index-bytes'),
    );
  } catch {
    return;
  }
  const { base, sha256: indexHash, size: indexSize } = pin;
  // Keep the pinned index and in-flight requests independent of program eviction.
  const transfers = new Map<string, Transfer>();
  const programs = new Map<string, ArrayBuffer>();
  let cachedBytes = 0;

  async function fetchFile(url: string, size: number, hash: string, signal: AbortSignal) {
    const response = await fetch(url, {
      signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
    });
    if (response.status !== 200 || !response.body) throw unavailable();
    return readVerified(response.body, 'prepared example', { size, sha256: hash }, signal);
  }

  // Keep only verified bytes for this pinned directory. An aborted reader releases its own slot immediately.
  async function load(hash: string, suffix: string, size: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const url = base + hash + suffix;
    const cached = programs.get(url);
    if (cached) {
      if (cached.byteLength !== size) throw unavailable();
      programs.delete(url);
      programs.set(url, cached);
      return cached;
    }
    let transfer = transfers.get(url);
    if (!transfer) {
      const request = new AbortController();
      const data = fetchFile(url, size, hash, request.signal);
      transfer = { request, consumers: 0, data };
      transfers.set(url, transfer);
      void data.catch(() => {
        request.abort();
        if (transfers.get(url) === transfer) transfers.delete(url);
      });
    }
    const task = transfer;
    task.consumers++;
    try {
      const data = await waitFor(task.data, signal);
      signal.throwIfAborted();
      // Count each verified transfer once, even if a second ID declares a different size.
      if (suffix === '.wasm' && transfers.get(url) === task) {
        transfers.delete(url);
        programs.set(url, data);
        cachedBytes += data.byteLength;
        for (const [oldest, bytes] of programs) {
          if (cachedBytes <= maxWasmBytes) break;
          programs.delete(oldest);
          cachedBytes -= bytes.byteLength;
        }
      }
      if (data.byteLength !== size) throw unavailable();
      return data;
    } finally {
      task.consumers--;
      if (signal.aborted && !task.consumers && transfers.get(url) === task) {
        transfers.delete(url);
        task.request.abort();
      }
    }
  }

  return async function run(
    id: string,
    source: string,
    entry: CompilerSpec,
    stdin: string,
    stop: AbortSignal,
    progress: (value: Progress) => void,
  ) {
    const timeout = new AbortController();
    const timer = window.setTimeout(() => timeout.abort(), 180000);
    try {
      const signal = AbortSignal.any([stop, timeout.signal]);
      if (!exampleId.test(id)) throw unavailable();
      progress({ stage: 'queued' });
      // Match the SDK's microtask before job.start so mixed clicks enter the queue in order.
      await Promise.resolve();
      return await scheduler.run(false, signal, async () => {
        progress({ stage: 'loading' });
        const index = await load(indexHash, '.json', indexSize, signal);
        const item = readIndex(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(index))).get(id);
        if (
          !item ||
          entry.version !== item.nimVersion ||
          (await waitFor(sha256(new TextEncoder().encode(source)), signal)) !== item.sourceSha256 ||
          (await waitFor(toolchainSha256(entry), signal)) !== item.toolchainSha256
        )
          throw unavailable();
        const program = await load(item.wasmSha256, '.wasm', item.wasmBytes, signal);
        signal.throwIfAborted();
        progress({ stage: 'starting' });
        const runtime = {
          script: new Blob([__NIMPLAY_RUNTIME__], { type: 'text/javascript' }),
          sha256: item.wasmSha256,
        };
        const result = await WorkerClient.run<WorkerResult>(runtime, signal, (client, finish) => {
          const { worker } = client;
          client.deadline(finish);
          worker.onerror = worker.onmessageerror = () => finish(unavailable());
          worker.onmessage = ({ data }: MessageEvent<unknown>) => {
            if (!isReply(data)) finish(unavailable());
            else if (data.type === 'stage' && data.stage === 'Running') progress({ stage: 'running' });
            else if (data.type === 'result' && data.format === 'prepared') finish(data);
            else finish(unavailable());
          };
          worker.postMessage({
            type: 'prepared',
            version: protocol,
            program: new Blob([program], { type: 'application/wasm' }),
            stdin,
          } satisfies RuntimeRequest);
        });
        if (result instanceof Error) throw result;
        return publicResult(entry.version, result);
      });
    } catch (error) {
      stop.throwIfAborted();
      if (timeout.signal.aborted || error instanceof WorkerTimeoutError)
        throw new NimPlayError('TIMEOUT', 'Prepared run timed out.');
      throw unavailable();
    } finally {
      clearTimeout(timer);
    }
  };
}

export type Prepared = NonNullable<ReturnType<typeof prepared>>;
