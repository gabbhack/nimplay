import { mb, type RunJob } from '../application/run-job.ts';
import { downloadSize, type Installation } from '../infrastructure/compiler-cache.ts';
import type { Pane, RunSnapshot } from '../domain/project.ts';
import type { WorkerResult } from '../infrastructure/worker-replies.ts';

export interface ScanCommands {
  snapshot: (selected: Pane[]) => { input: RunSnapshot; link: Promise<string> };
}
export interface Row {
  id: string;
  changed: boolean;
  label: string;
  text: string;
  value: string;
}
interface Options {
  range: Installation[];
  binary: boolean;
  compare: string;
  comparison: string;
  format: string;
}

// Each probe receives whether the result differs from the oldest version.
function* bisect(count: number): Generator<number, void, boolean> {
  let low = 0,
    high = count - 1;
  yield low;
  if (!(yield high)) return;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (yield mid) high = mid;
    else low = mid;
  }
}

export function estimate(range: Installation[], format: string, binary: boolean) {
  const panes = range.map((compiler) => ({ compiler, format }));
  if (!binary) return `${range.length} versions · ${mb(downloadSize(panes))} to download`;

  // Try each possible boundary. downloadSize counts a shared SDK only once.
  let bytes = 0,
    count = 0;
  for (let first = 1; first < range.length; first++) {
    const path = [],
      search = bisect(range.length);
    for (let step = search.next(); !step.done; step = search.next(step.value >= first)) {
      const pane = panes[step.value];
      if (pane) path.push(pane);
    }
    count = Math.max(count, path.length);
    bytes = Math.max(bytes, downloadSize(path));
  }
  return `${range.length} versions · Up to ${count} checks · Up to ${mb(bytes)} to download`;
}

function outcome(result: WorkerResult, compare: string) {
  const { compiled, code, output, cases, stderr, diagnostics } = result;
  if (result.truncated) throw Error(stderr.trim());
  if (compare === 'check' ? code !== 0 : !compiled) {
    const issue = diagnostics.find((item) => item.level === 'Error');
    const reason = issue ? `${issue.file}:${issue.line}:${issue.column} ${issue.message}` : stderr.trim();
    return { value: 'Compilation failed', detail: reason };
  }
  if (compare === 'check') return { value: 'Passed' };
  if (compare === 'wasm') return { value: 'Built' };
  // Compare cases individually. Concatenation can hide changes at case boundaries.
  if (compare === 'exit') {
    if (result.trap) return { value: 'Trap: ' + result.trap };
    return { value: 'Exit ' + JSON.stringify(cases ? cases.map((c) => c.trap || c.code) : code) };
  }
  const exact = (text: string, escaped?: boolean) => (escaped ? { bytes: text } : text);
  return {
    value: JSON.stringify(
      cases ? cases.map((c) => exact(c.actual, c.escaped)) : exact(output, result.escaped),
    ),
  };
}

function block(text: string, language = '') {
  let fence = '```';
  for (const [ticks] of text.matchAll(/`{3,}/g)) {
    if (ticks.length >= fence.length) fence = ticks + '`';
  }
  return `${fence}${language}\n${text}\n${fence}`;
}

function markdown(
  { range, comparison, binary }: Options,
  input: RunSnapshot,
  rows: (Row | undefined)[],
  summary: string,
  link: string,
) {
  const { source, modules, flags, packages, cases } = input;
  const oldest = range[0],
    newest = range.at(-1);
  if (!oldest || !newest) throw Error('Empty compiler range.');
  const first = rows.findIndex((row) => row?.changed);
  // A share link has room for six panes. For longer ranges open the two
  // neighbours at the change, keeping the project captured at scan start.
  const before = rows[first - 1],
    after = rows[first];
  if (range.length > 6 && before && after) {
    const url = new URL(link);
    const params = new URLSearchParams(url.hash.slice(1));
    params.set('v', [before.id, after.id].join(','));
    // Only the devel endpoint carries a per-pane revision in the report link.
    if (!range[first]?.revision) params.delete('o');
    url.hash = params.toString();
    link = url.href;
  }
  const lines = [
    `## Nim · ${comparison}`,
    summary,
    `[Open in NimPlay](<${link}>)`,
    `In **Find regression**, select Nim ${oldest.id} through ${newest.id}, ` +
      `**${comparison}**, and **${binary ? 'Binary search' : 'Linear scan'}**. Start the scan.`,
    `**Flags** ${flags || 'Default'}`,
  ];
  if (newest.revision) lines.push('**Nim devel** ' + newest.revision);
  if (binary) lines.push('Binary search assumes a monotone change. Intermediate versions can be skipped.');
  if (packages.length)
    lines.push('**Packages** ' + packages.map((p) => p.name + (p.sha ? '@' + p.sha : '')).join(', '));
  if (cases.length) lines.push('### Program input', block(JSON.stringify(cases, null, 2), 'json'));
  for (const [name, text] of [['main.nim', source], ...modules] as const)
    lines.push('### ' + name, block(text, 'nim'));
  lines.push(
    '### Checked versions',
    block(
      rows
        .filter((row) => row !== undefined)
        .map((row) => `Nim ${row.id}  ${row.label}  ${row.text}`)
        .join('\n'),
    ),
  );
  return lines.join('\n\n');
}

export function createScan(
  { snapshot }: ScanCommands,
  options: Options,
  report: (checked: Row[], message: string, done: boolean) => void,
) {
  const { range, binary, compare, format } = options;
  const rows: (Row | undefined)[] = [];
  let input: RunSnapshot,
    job: RunJob | undefined,
    summary = '',
    link: Promise<string | undefined>,
    linkError = '';
  let done = false;

  function finish(message: string) {
    done = true;
    const checked = rows.filter((row) => row !== undefined);
    summary = `${message} ${checked.length} of ${range.length} checked.`;
    report(checked, summary, true);
  }

  function stop() {
    if (done) return;
    job?.request?.abort();
    finish('Stopped.');
  }

  async function issue() {
    const url = await link;
    if (!url) throw Error(linkError || 'Could not create a NimPlay link for this project.');
    return markdown(options, input, rows, summary, url);
  }

  function record(i: number, id: string, result: WorkerResult) {
    const { value, detail } = outcome(result, compare);
    const changed = i > 0 && value !== rows[0]?.value;
    const label = i === 0 ? 'Baseline' : changed ? 'Changed' : 'Same';
    const text = detail ? value + ' · ' + detail : value;
    rows[i] = { id, value, changed, label, text };
    return changed;
  }

  async function search() {
    let compiler;
    try {
      const selected = range
        .filter((_, i) => range.length <= 6 || i === 0 || i === range.length - 1)
        .map(({ id, revision }) => ({ id, format, revision }));
      const captured = snapshot(selected);
      const { source, modules, flags, packages, cases } = (input = captured.input);
      link = captured.link.catch((error: unknown) => {
        linkError = error instanceof Error ? error.message : String(error);
        return undefined;
      });
      const probes = binary ? bisect(range.length) : range.keys();
      let step = probes.next();
      while (!step.done) {
        const i = step.value;
        compiler = range[i];
        if (!compiler) throw Error('Unknown compiler.');
        const checked = rows.filter((row) => row !== undefined);
        report(checked, `Checking Nim ${compiler.id}… · ${checked.length} checked`, false);
        job = compiler.fork();
        const result = await job.start(source, format, flags, { modules, packages, cases });
        if (done) return;
        if (job.error || !result) throw Error(job.error || 'No compiler result.');
        step = probes.next(record(i, compiler.id, result));
      }
      const first = rows.findIndex((row) => row?.changed);
      const before = rows[first - 1],
        after = rows[first];
      finish(
        before && after
          ? `First change in Nim ${after.id} after ${before.id}.`
          : binary && range.length > 2
            ? 'Endpoints match. Intermediate versions were skipped.'
            : 'No change found.',
      );
    } catch (error) {
      if (!done)
        finish(
          `Incomplete${compiler ? ' at Nim ' + compiler.id : ''}. ${error instanceof Error ? error.message : String(error)}`,
        );
    }
  }

  return { search, stop, issue };
}
