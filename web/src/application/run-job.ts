import { parseFlags } from '../domain/flags.ts';
import type { Component, Installation } from '../infrastructure/compiler-cache.ts';
import { WorkerClient, type Devices } from '../infrastructure/worker-client.ts';
import type { RunInput } from '../workers/protocol.ts';
import { Scheduler } from './scheduler.ts';

const device = navigator as Navigator & { deviceMemory?: number; userAgentData?: { mobile: boolean } };
const serial =
  (device.deviceMemory ?? Infinity) <= 4 ||
  device.userAgentData?.mobile ||
  matchMedia('(pointer: coarse)').matches;
const scheduler = new Scheduler(serial ? 1 : 2);
export const jspi =
  typeof Reflect.get(WebAssembly, 'Suspending') === 'function' &&
  typeof Reflect.get(WebAssembly, 'promising') === 'function';
export const smp = globalThis.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined';
export const mb = (bytes: number) => (bytes / 1e6).toFixed(1) + ' MB';

export class DownloadFailure extends Error {
  readonly component: Component;

  constructor(component: Component, message: string, cause: unknown) {
    super(message, { cause });
    this.component = component;
  }
}

interface Failure extends Error {
  retries?: { file: Component }[];
  files?: Component[];
}

export function asError(cause: unknown) {
  return cause instanceof Error ? cause : Error(String(cause));
}

// A pane and the download manager have independent progress and Stop controls.
export abstract class CompilerTask {
  abstract readonly installation: Installation;
  readonly update: () => void;
  stage = '';
  request: AbortController | null = null;
  failure: Failure | null = null;
  downloading: Component[] = [];
  transferSize = 0;

  constructor(update: () => void) {
    this.update = update;
  }

  fork(): RunJob {
    return new RunJob(this.installation);
  }
  get bytes() {
    return this.downloading.reduce((sum, f) => sum + f.bytes, 0);
  }
  get error() {
    return this.failure?.message || '';
  }

  get status(): string {
    if (this.stage === 'Downloading') {
      return `${Math.floor((this.bytes * 100) / this.transferSize)}% · ${mb(this.bytes)} / ${mb(this.transferSize)}`;
    }
    if (this.stage === 'Queued') return this.stage;
    return this.stage ? this.stage + '…' : this.installation.idleStatus;
  }

  protected async perform<A>(
    required: Component[],
    stage: 'Queued' | 'Loading',
    operation: (signal: AbortSignal) => Promise<A | Error>,
  ): Promise<A | undefined> {
    if (this.request) return;
    const request = (this.request = new AbortController());
    this.failure = null;
    this.stage = stage;
    this.update();
    try {
      const result = await operation(request.signal);
      if (request.signal.aborted) return;
      if (result instanceof Error) this.failure = result;
      else return result;
    } catch (cause) {
      if (request.signal.aborted) return;
      const error: Failure = asError(cause);
      // Only the reported failure needs a retry, not every cancelled sibling.
      if (cause instanceof DownloadFailure) {
        const owner =
          (cause.component.layer && this.installation.store.layers[cause.component.layer]) ||
          this.installation;
        error.retries = [cause.component.retryFor(owner)];
        error.files = owner.files.filter((file) => required.includes(file));
      } else if (stage === 'Loading') {
        // A manager operation can fail before any download (e.g. Web Locks).
        error.retries = required.map((file) => file.retryFor(this.installation));
        error.files = required;
      }
      this.failure = error;
    } finally {
      this.request = null;
      this.stage = '';
      this.downloading = [];
      this.update();
    }
  }

  start(source: string, format = 'run', flags = '', project: RunInput = {}, devices?: Devices) {
    const installation = this.installation;
    const linux = format === 'run' ? project.linux : undefined;
    const required = installation.filesFor(format, linux);
    return this.perform(required, 'Queued', (signal) => {
      if (typeof source !== 'string') throw Error('Missing program source.');
      if (format !== 'run' && !installation.formats.includes(format)) {
        throw Error(`Unsupported output format for ${installation.name}`);
      }
      if (linux) {
        if (!installation.supportsLinux) throw Error('This compiler does not support Linux ARM64.');
        if (!jspi) throw Error('Linux requires WebAssembly JSPI. Select WASI or update your browser.');
        if (linux.mode !== 'single' && !installation.threads)
          throw Error('Linux threads require Nim 2.4 or newer.');
        if (linux.mode === 'smp' && !smp)
          throw Error('Two CPUs require a cross-origin isolated page (COOP/COEP).');
      }
      const options = parseFlags(flags);
      const { engine, bridgeVersion, packageC } = installation;
      if (engine === 'Linux') throw Error('Select a compiler before running.');
      return scheduler.run(linux?.mode === 'smp', signal, async () => {
        const { files, transfer } = await installation.ensureFiles(this, required, signal);
        signal.throwIfAborted();
        for (const layer of installation.layersFor(linux)) layer.verified = true;
        this.stage = 'Starting';
        this.update();
        return WorkerClient.compile(
          {
            engine,
            bridgeVersion,
            packageC,
            files,
            source,
            format,
            options,
            project: engine === 'Nim' ? { ...project, linux } : { cases: project.cases },
          },
          transfer,
          signal,
          (stage) => {
            this.stage = stage;
            this.update();
          },
          devices,
        );
      });
    });
  }
}

export class RunJob extends CompilerTask {
  readonly installation: Installation;

  constructor(installation: Installation) {
    super(installation.update);
    this.installation = installation;
  }

  get id() {
    return this.installation.id;
  }
  get name() {
    return this.installation.name;
  }
  get label() {
    return this.installation.label;
  }
  get engine() {
    return this.installation.engine;
  }
  get revision() {
    return this.installation.revision;
  }
  get formats() {
    return this.installation.formats;
  }
  get supportsLinux() {
    return this.installation.supportsLinux;
  }
  get threads() {
    return this.installation.threads;
  }
  get complete() {
    return this.installation.complete;
  }
  get partial() {
    return this.installation.partial;
  }
  get size() {
    return this.installation.size;
  }
  layersFor(linux?: RunInput['linux']) {
    return this.installation.layersFor(linux);
  }
  filesFor(format: string, linux?: RunInput['linux']) {
    return this.installation.filesFor(format, linux);
  }
}
