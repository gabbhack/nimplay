import type { Editor } from 'codemirror';
import * as Effect from 'effect/Effect';
import { runtime } from '../application/runtime.ts';
import { WorkerClient } from '../infrastructure/worker-client.ts';

let request: AbortController | undefined;

export async function formatDocument(editor: Editor, notice: (message: string) => void) {
  request?.abort();
  const doc = editor.getDoc(),
    source = doc.getValue();
  if (!source.trim()) {
    notice('Nothing to format.');
    return;
  }
  // Nim stops at NUL and UTF-8 encoding replaces unpaired surrogates.
  if (/[\0\ud800-\udfff]/u.test(source)) {
    notice('Cannot format NUL or invalid Unicode.');
    return;
  }
  const generation = doc.changeGeneration();
  const current = (request = new AbortController());
  notice('Formatting…');
  try {
    const result = await runtime.runPromise(Effect.either(Effect.scoped(WorkerClient.format(source))), {
      signal: current.signal,
    });
    if (current.signal.aborted) return;
    if (editor.getDoc() !== doc || !doc.isClean(generation)) {
      notice('Module changed. Formatting skipped.');
      return;
    }
    if (result._tag === 'Left') {
      notice(result.left.message);
      return;
    }
    const output = result.right;
    if (!output.trim()) {
      notice('No output from nimpretty.');
      return;
    }
    if (output === source) {
      notice('Already formatted.');
      return;
    }
    editor.operation(() => {
      const selections = doc.listSelections();
      const line = doc.lastLine();
      doc.replaceRange(output, { line: 0, ch: 0 }, { line, ch: doc.getLine(line).length }, 'format');
      doc.setSelections(selections);
    });
    notice('Formatted with nimpretty.');
  } catch {
    if (!current.signal.aborted) notice('Formatter unavailable.');
  } finally {
    if (request === current) request = undefined;
  }
}
