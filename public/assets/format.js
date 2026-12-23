let cancel;

export function formatDocument(editor, notice) {
  cancel?.();
  const doc = editor.getDoc(), source = doc.getValue();
  if (!source.trim()) return notice('Nothing to format.');
  // Nim stops at NUL and UTF-8 encoding replaces unpaired surrogates.
  if (/[\0\ud800-\udfff]/u.test(source)) return notice('Cannot format NUL or invalid Unicode.');
  const generation = doc.changeGeneration();
  let worker, timer;
  function finish(message) {
    clearTimeout(timer);
    worker?.terminate();
    cancel = null;
    if (message) notice(message);
  }

  try {
    worker = new Worker(new URL('./format-worker.js', import.meta.url));
    cancel = finish;
    timer = setTimeout(() => finish('Formatting timed out.'), 30000);
    worker.onerror = () => finish('Formatter unavailable.');
    worker.onmessage = ({ data }) => {
      if (editor.getDoc() !== doc || !doc.isClean(generation)) return finish('Module changed. Formatting skipped.');
      if (data?.error) return finish(data.error);
      if (typeof data?.output !== 'string' || !data.output.trim()) return finish('No output from nimpretty.');
      if (data.output === source) return finish('Already formatted.');
      editor.operation(() => {
        const selections = doc.listSelections();
        doc.replaceRange(data.output, { line: 0, ch: 0 }, { line: doc.lastLine() }, 'format');
        doc.setSelections(selections);
      });
      finish('Formatted with nimpretty.');
    };
    notice('Formatting…');
    worker.postMessage(source);
  } catch {
    finish('Formatter unavailable.');
  }
}
