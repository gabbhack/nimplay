import { sha256 } from '../domain/digest.ts';
import type { CompilerFile } from '../domain/compiler.ts';
import { IntegrityError } from './catalog.ts';

export class DigestError extends Error {}
export class BodyReadError extends TypeError {}

// Bound both network and persistent cache reads before handing bytes to a worker.
export async function readVerified(
  body: ReadableStream<Uint8Array>,
  name: string,
  meta: CompilerFile,
  signal?: AbortSignal,
  progress?: (offset: number) => void,
  verify = true,
) {
  signal?.throwIfAborted();
  const buffer = new Uint8Array(meta.size);
  const reader = body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', cancel, { once: true });
  let offset = 0;
  try {
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (cause) {
        signal?.throwIfAborted();
        if (cause instanceof DigestError || (cause instanceof Error && cause.name === 'AbortError'))
          throw cause;
        throw new BodyReadError(cause instanceof Error ? cause.message : 'Download failed.', { cause });
      }
      const { done, value } = chunk;
      if (done) break;
      if (offset + value.byteLength > meta.size) {
        cancel();
        throw new IntegrityError('Oversized download: ' + name);
      }
      buffer.set(value, offset);
      offset += value.byteLength;
      progress?.(offset);
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
  signal?.throwIfAborted();
  if (offset !== meta.size) throw new IntegrityError('Incomplete download: ' + name);
  if (verify) {
    const digest = await sha256(buffer).catch((cause: unknown) => {
      throw new DigestError('Cannot verify compiler files.', { cause });
    });
    signal?.throwIfAborted();
    if (digest !== meta.sha256) throw new IntegrityError('Checksum mismatch: ' + name);
  }
  return buffer.buffer;
}

export function remoteOptions(reload: boolean): RequestInit {
  return {
    mode: 'cors',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: reload ? 'reload' : 'default',
  };
}
