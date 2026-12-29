import { mb } from '../application/run-job.ts';
import { maxLength } from '../domain/project.ts';
import { sourceOffsets } from '../domain/position.ts';
import type { Progress, RunResult } from '../sdk/types.ts';
import type { Block } from './blocks.ts';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, part: string, text = '') {
  const el = document.createElement(tag);
  el.part.add(part);
  el.textContent = text;
  return el;
}

function button(part: string, label: string) {
  const el = element('button', part, label);
  el.type = 'button';
  return el;
}

function area(part: string, name: string, rows: number) {
  const el = element('textarea', part);
  el.setAttribute('aria-label', name);
  el.spellcheck = false;
  el.autocomplete = 'off';
  el.rows = rows;
  return el;
}

export function view(block: Block, bytes: number | undefined) {
  const { pre, editable, version } = block;
  const host = document.createElement('nim-play-controls');
  host.dataset.theme = block.theme;
  const root = host.attachShadow({ mode: 'open' });
  const status = element('div', 'status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  pre.after(host);
  if (block.error || bytes === undefined) {
    status.textContent = block.error ?? 'This release does not include that Nim version.';
    root.append(status);
    return { host };
  }

  const run = button('run', 'Run');
  const check = button('check', 'Check');
  const stop = button('stop', 'Stop');
  const edit = button('edit', 'Edit');
  const reset = button('reset', 'Reset');
  const copy = button('copy', 'Copy');
  const open = button('open', 'Open in NimPlay');
  const actions = element('div', 'actions');
  actions.append(run, stop);
  if (block.expected !== undefined) actions.append(check);
  stop.hidden = true;
  if (editable) actions.append(edit);
  actions.append(reset, copy, open);
  const input = area('stdin', 'Standard input', 2);
  input.maxLength = maxLength;
  input.value = block.stdin;
  const label = element('label', 'input-label', 'Standard input ');
  label.append(input);
  const notice = element('div', 'notice');
  notice.setAttribute('aria-live', 'polite');
  const diagnostics = element('div', 'diagnostics');
  const stdout = area('stdout', 'Standard output', 3);
  const stderr = area('stderr', 'Standard error', 3);
  stdout.readOnly = stderr.readOnly = true;
  const output = element('div', 'output');
  const timing = element('div', 'timing');
  const comparison = element('div', 'comparison');
  output.append(timing, diagnostics, stdout, stderr, comparison);
  output.hidden = true;
  const versionInfo = element('div', 'version');
  root.append(
    versionInfo,
    label,
    actions,
    element(
      'small',
      'disclosure',
      'Open in NimPlay shares the current source with the editor and saves it in browser history.',
    ),
    notice,
    status,
    output,
  );

  const hidden = pre.getAttribute('hidden');
  let editor: HTMLTextAreaElement | undefined;
  const estimate = mb(bytes);
  function updateAction() {
    const prepared = block.example !== undefined;
    const edited = prepared && editor !== undefined && editor.value !== block.source;
    run.textContent = edited ? 'Compile and run' : 'Run';
    check.textContent = edited ? 'Compile and check' : 'Check';
    versionInfo.textContent =
      prepared && !edited
        ? `Nim ${version} · Prepared program. No compiler download.`
        : `Nim ${version} · First run downloads about ${estimate} before compression.`;
  }
  updateAction();

  function showEditor() {
    if (!editor) {
      editor = area('source', 'Source', Math.max(3, Math.min(16, block.source.split('\n', 16).length)));
      editor.value = block.source;
      pre.hidden = true;
      edit.hidden = true;
      const row = element('div', 'editor');
      row.append(editor);
      label.before(row);
    }
    editor.focus();
    return editor;
  }

  function restore() {
    if (!editor) return;
    if (hidden === null) pre.removeAttribute('hidden');
    else pre.setAttribute('hidden', hidden);
    editor.parentElement?.remove();
    editor = undefined;
    edit.hidden = false;
  }

  let action = run;
  function busy(running: boolean) {
    if (running) action = root.activeElement === check ? check : run;
    const focus = root.activeElement === (running ? action : stop);
    check.hidden = run.hidden = running;
    stop.hidden = !running;
    if (focus) (running ? stop : action).focus();
  }

  function clear() {
    status.textContent = notice.textContent = stdout.textContent = stderr.textContent = '';
    comparison.replaceChildren();
    diagnostics.replaceChildren();
    output.hidden = true;
  }

  function progress({ stage, loadedBytes, totalBytes }: Progress) {
    status.textContent =
      stage === 'downloading' && loadedBytes !== undefined && totalBytes !== undefined
        ? `Downloading ${mb(loadedBytes)} of ${mb(totalBytes)}`
        : stage.charAt(0).toUpperCase() + stage.slice(1) + '…';
  }

  function result(value: RunResult, source: string, stale: boolean, checking: boolean) {
    const { compiled, exitCode, trap, truncated, escaped } = value;
    const ok = compiled && exitCode === 0 && !truncated && trap === undefined;
    const messages = [
      !compiled ? 'Compilation failed' : `${ok ? 'Finished' : 'Failed'} · Exit code ${exitCode}`,
    ];
    if (trap !== undefined) messages.push('Trap: ' + trap);
    if (truncated) messages.push('Output truncated');
    if (escaped) messages.push('Invalid UTF-8 bytes escaped');
    status.textContent = messages.join(' · ');
    if (checking && !stale && block.expected !== undefined) {
      const expected = block.expected;
      const actual = value.stdout;
      let verdict = 'Cannot compare this result.';
      if (ok && !escaped) {
        if (actual === expected) verdict = 'Matches expected output.';
        else {
          let line = 1;
          for (let i = 0; i < expected.length && expected[i] === actual[i]; i++) {
            if (expected[i] === '\n') line++;
          }
          verdict = `First difference on line ${line}.`;
        }
      }
      status.append(' · ' + verdict);
      comparison.append(element('div', 'verdict', verdict));
      for (const [name, text] of [
        ['Input', block.stdin],
        ['Expected', expected],
        ['Actual', actual],
      ] as const) {
        const field = area('sample', name, 2);
        field.readOnly = true;
        field.textContent = name + ' ' + JSON.stringify(text);
        comparison.append(field);
      }
    }
    if (stale) previous();
    timing.textContent = [
      value.compileMs === undefined ? '' : `Compile ${Math.round(value.compileMs)} ms`,
      value.runMs === undefined ? '' : `Run ${value.runMs.toFixed(1)} ms`,
    ]
      .filter(Boolean)
      .join(' · ');
    output.hidden = false;
    stdout.textContent = value.stdout;
    stderr.textContent = value.stderr;
    stdout.hidden = !value.stdout;
    stderr.hidden = !value.stderr;
    const offsetAt = editable && !stale && value.diagnostics.length ? sourceOffsets(source) : undefined;
    for (const { file, line, column, level, message } of value.diagnostics) {
      const row = element('div', 'diagnostic');
      const location = `${file}:${line}:${column}`;
      const offset = file === 'main.nim' ? offsetAt?.(line, column) : undefined;
      if (offset !== undefined) {
        const jump = button('location', location);
        jump.onclick = () => showEditor().setSelectionRange(offset, offset);
        row.append(jump);
      } else row.append(location);
      row.append(' ' + level + ': ' + message);
      diagnostics.append(row);
    }
  }

  function previous() {
    if (comparison.childElementCount) {
      comparison.replaceChildren();
      status.textContent = 'Check again after editing.';
    } else status.prepend('Previous input · ');
    for (const jump of diagnostics.querySelectorAll('button')) jump.replaceWith(jump.textContent);
  }

  return {
    host,
    root,
    run,
    check,
    stop,
    edit,
    reset,
    copy,
    open,
    input,
    notice,
    status,
    source: () => editor?.value ?? block.source,
    showEditor,
    updateAction,
    restore,
    busy,
    clear,
    progress,
    result,
    previous,
  };
}
