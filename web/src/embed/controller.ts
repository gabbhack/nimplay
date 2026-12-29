import type { CompilerSpec } from '../domain/compiler.ts';
import type { Prepared } from './precompiled.ts';
import { programURL } from '../domain/fragment.ts';
import { NimPlayError } from '../sdk/contract.ts';
import type { Nim, Progress } from '../sdk/types.ts';
import type { Block } from './blocks.ts';
import { normalizeSource } from './source.ts';
import { view } from './view.ts';

export function attach(
  block: Block,
  compiler: CompilerSpec | undefined,
  playground: string,
  client: (version: string) => Nim,
  active: Set<() => void>,
  fast: Prepared | undefined,
) {
  const { version } = block;
  if (block.example !== undefined && !fast)
    block = { ...block, error: 'Unsupported or missing prepared example configuration.' };
  const bytes = compiler && Object.values(compiler.files).reduce((sum, file) => sum + file.size, 0);
  const controls = view(block, bytes);
  const { host } = controls;
  if (!controls.root || !compiler) return { host, destroy: () => host.remove() };
  const ui = controls;
  const entry = compiler;
  const lifetime = new AbortController();
  const options = { signal: lifetime.signal };
  let generation = 0;
  let job: AbortController | undefined;
  let stale = false;
  let completed = false;
  let inputEdited = false;

  function stop() {
    if (!job) return;
    generation++;
    job.abort();
    ui.status.textContent = 'Stopped';
  }

  async function run(check = false) {
    if (job) return;
    ui.clear();
    completed = stale = false;
    let source: string;
    try {
      source = normalizeSource(ui.source());
    } catch (error) {
      ui.status.textContent = error instanceof Error ? error.message : 'Invalid source.';
      return;
    }
    // Textareas normalize CR. Preserve the author's original stdin until edited.
    const stdin = !check && inputEdited ? ui.input.value : block.stdin;
    const id = ++generation;
    job = new AbortController();
    active.add(stop);
    ui.busy(true);
    try {
      const onProgress = (progress: Progress) => {
        if (id === generation) ui.progress(progress);
      };
      const result =
        fast && block.example !== undefined && source === block.source
          ? await fast(block.example, source, entry, stdin, job.signal, onProgress)
          : await client(version).run(source, { stdin, signal: job.signal, onProgress });
      if (id !== generation) return;
      ui.result(result, source, stale, check);
      completed = true;
    } catch (error) {
      if (id !== generation) return;
      ui.status.textContent =
        error instanceof NimPlayError
          ? error.message
          : error instanceof DOMException && error.name === 'AbortError'
            ? 'Stopped'
            : 'Cannot run this example.';
    } finally {
      active.delete(stop);
      job = undefined;
      if (!lifetime.signal.aborted) ui.busy(false);
    }
  }

  ui.root.addEventListener(
    'input',
    (event) => {
      if (event.target === ui.input) inputEdited = true;
      if (completed && !stale) ui.previous();
      stale = true;
      ui.updateAction();
    },
    options,
  );
  ui.run.addEventListener('click', () => void run(), options);
  ui.check.addEventListener('click', () => void run(true), options);
  ui.stop.addEventListener('click', stop, options);
  ui.edit.addEventListener('click', ui.showEditor, options);
  ui.reset.addEventListener(
    'click',
    () => {
      stop();
      ui.clear();
      ui.restore();
      ui.updateAction();
      completed = inputEdited = false;
      ui.input.value = block.stdin;
      if (block.editable) ui.edit.focus();
    },
    options,
  );
  ui.copy.addEventListener(
    'click',
    () => {
      const source = ui.source();
      const copied = () => {
        ui.notice.textContent = 'Copied';
      };
      const manual = () => {
        ui.notice.textContent = 'Select the source and copy it manually.';
      };
      try {
        void navigator.clipboard.writeText(source).then(copied, manual);
      } catch {
        manual();
      }
    },
    options,
  );
  ui.open.addEventListener(
    'click',
    () => {
      try {
        const href = programURL(playground, normalizeSource(ui.source()), version);
        window.open(href, '_blank', 'noopener,noreferrer');
        ui.notice.textContent = 'If the editor did not open, use Copy.';
      } catch {
        ui.notice.textContent = 'Cannot open this program. Use Copy instead.';
      }
    },
    options,
  );

  function destroy() {
    lifetime.abort();
    stop();
    ui.restore();
    ui.clear();
    host.remove();
  }
  return { host, destroy };
}
