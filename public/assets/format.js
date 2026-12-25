import * as Effect from 'effect/Effect';
import { runtime } from '../../web/src/application/runtime.ts';
import { WorkerClient } from '../../web/src/infrastructure/worker-client.ts';

let request;

export async function formatDocument(editor, notice) {
  request?.abort();
  const doc = editor.getDoc(), source = doc.getValue();
  if (!source.trim()) return notice('Nothing to format.');
  // Nim stops at NUL and UTF-8 encoding replaces unpaired surrogates.
  if (/[\0\ud800-\udfff]/u.test(source)) return notice('Cannot format NUL or invalid Unicode.');
  const generation = doc.changeGeneration();
  const current = request = new AbortController();
  notice('Formatting…');
  try {
    const result = await runtime.runPromise(Effect.either(Effect.scoped(WorkerClient.format(source))),
      { signal: current.signal });
    if (current.signal.aborted) return;
    if (editor.getDoc() !== doc || !doc.isClean(generation)) return notice('Module changed. Formatting skipped.');
    if (result._tag === 'Left') return notice(result.left.message);
    const output = result.right;
    if (!output.trim()) return notice('No output from nimpretty.');
    if (output === source) return notice('Already formatted.');
    editor.operation(() => {
      const selections = doc.listSelections();
      doc.replaceRange(output, { line: 0, ch: 0 }, { line: doc.lastLine() }, 'format');
      doc.setSelections(selections);
    });
    notice('Formatted with nimpretty.');
  } catch {
    if (!current.signal.aborted) notice('Formatter unavailable.');
  } finally {
    if (request === current) request = null;
  }
}
