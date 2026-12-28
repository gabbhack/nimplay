import { comparable } from '../domain/diff.ts';
import { createDiff, type DiffControls } from './diff.ts';
import { element } from './dom.ts';
import { highlight } from './highlight.ts';
import { formatNames, type Diagnostic, type PlaygroundPane, type DisplayResult } from './panes.svelte.ts';
import type { createEditor } from './editor.ts';

export function formatIssue(issue: Diagnostic) {
  let file = issue.file;
  if (file.startsWith('/packages/')) file = file.slice(1);
  else if (/^\/(?:tmp|src)\//.test(file)) file = file.slice(5);
  else if (file.startsWith('/')) file = file.slice(file.lastIndexOf('/') + 1);
  return `${file}:${issue.line}:${issue.column} ${issue.level}: ${issue.message}`;
}

export function createOutput(
  panes: PlaygroundPane[],
  ui: DiffControls & { readonly diff: boolean },
  copy: ReturnType<typeof createEditor>['copy'],
) {
  const { clearHighlights, renderDiff, advance, scroll, redraw } = createDiff(panes, ui);
  function copyOutput(result: DisplayResult | null) {
    if (!result) return;
    const { diagnostics, stderr, output, format, code } = result;
    if (format !== 'run' && !code) return void copy(output, `${formatNames[format] ?? format} copied`);
    const separator = stderr && output && !stderr.endsWith('\n') ? '\n' : '';
    void copy([...diagnostics.map(formatIssue), stderr + separator + output].join('\n'), 'Output copied');
  }

  function draw(pane: PlaygroundPane, first?: DisplayResult | null) {
    const { el, result, stdout } = pane;
    if (!el) return;
    const reference = first && result && first !== result && comparable(first, result) ? first.output : null;
    if (pane.drawn === result && pane.reference === reference) return;
    clearHighlights(pane);
    pane.reference = reference;
    pane.drawn = result;
    if (!stdout) return;
    if (!result) {
      stdout.replaceChildren();
      return;
    }
    renderDiff(pane, reference);
    if (stdout.tagName === 'CODE') {
      pane.highlight = highlight(stdout, result.format, element('.output', HTMLElement, el));
    }
  }

  let filters = '';
  function drawOutputs() {
    const next = ui.diff ? [ui.spaces, ui.comments, ui.hide].join() : '';
    if (filters !== next) redraw();
    filters = next;
    const [base, ...peers] = panes;
    if (!base) return;
    for (const pane of peers) draw(pane, ui.diff ? base.result : null);
    draw(base);
  }

  return { copyOutput, advance, scroll, clearHighlights, drawOutputs };
}
