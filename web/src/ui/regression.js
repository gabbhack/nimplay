import { mb } from '../application/run-job.ts';
import { downloadSize } from '../infrastructure/compiler-cache.ts';

// Each probe receives whether the result differs from the oldest version.
function* bisect(count) {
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

export function estimate(range, format, binary) {
  const panes = range.map((compiler) => ({ compiler, format }));
  if (!binary) return `${range.length} versions · ${mb(downloadSize(panes))} to download`;

  // Try each possible boundary. downloadSize counts a shared SDK only once.
  let bytes = 0,
    count = 0;
  for (let first = 1; first < range.length; first++) {
    const path = [],
      search = bisect(range.length);
    for (let step = search.next(); !step.done; step = search.next(step.value >= first)) {
      path.push(panes[step.value]);
    }
    count = Math.max(count, path.length);
    bytes = Math.max(bytes, downloadSize(path));
  }
  return `${range.length} versions · Up to ${count} checks · Up to ${mb(bytes)} to download`;
}

function outcome(result, compare) {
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
  const exact = (text, escaped) => (escaped ? { bytes: text } : text);
  return {
    value: JSON.stringify(
      cases ? cases.map((c) => exact(c.actual, c.escaped)) : exact(output, result.escaped),
    ),
  };
}

function block(text, language = '') {
  let fence = '```';
  for (const [ticks] of text.matchAll(/`{3,}/g)) {
    if (ticks.length >= fence.length) fence = ticks + '`';
  }
  return `${fence}${language}\n${text}\n${fence}`;
}

function markdown({ input, range, comparison, binary, rows, summary }, link) {
  const { source, modules, flags, packages, cases } = input;
  const first = rows.findIndex((row) => row?.changed);
  // A share link has room for six panes. For longer ranges open the two
  // neighbours at the change, keeping the project captured at scan start.
  if (range.length > 6 && first > 0 && rows[first - 1]) {
    const url = new URL(link);
    const params = new URLSearchParams(url.hash.slice(1));
    params.set('v', [range[first - 1].id, range[first].id].join(','));
    // Only the devel endpoint carries a per-pane revision in the report link.
    if (!range[first].revision) params.delete('o');
    url.hash = params;
    link = url.href;
  }
  const lines = [
    `## Nim · ${comparison}`,
    summary,
    `[Open in NimPlay](<${link}>)`,
    `In **Find regression**, select Nim ${range[0].id} through ${range.at(-1).id}, ` +
      `**${comparison}**, and **${binary ? 'Binary search' : 'Linear scan'}**. Start the scan.`,
    `**Flags** ${flags || 'Default'}`,
  ];
  if (range.at(-1).revision) lines.push('**Nim devel** ' + range.at(-1).revision);
  if (binary) lines.push('Binary search assumes a monotone change. Intermediate versions can be skipped.');
  if (packages.length)
    lines.push('**Packages** ' + packages.map((p) => p.name + (p.sha ? '@' + p.sha : '')).join(', '));
  if (cases.length) lines.push('### Program input', block(JSON.stringify(cases, null, 2), 'json'));
  for (const [name, text] of [['main.nim', source], ...modules])
    lines.push('### ' + name, block(text, 'nim'));
  lines.push(
    '### Checked versions',
    block(
      rows
        .filter(Boolean)
        .map((row) => `Nim ${row.id}  ${row.label}  ${row.text}`)
        .join('\n'),
    ),
  );
  return lines.join('\n\n');
}

export function createScan({ snapshot, issueLink }, { range, binary, compare, comparison, format }, report) {
  const rows = [];
  const scan = { range, binary, comparison, rows };
  let done = false;

  function finish(message) {
    done = true;
    const checked = rows.filter(Boolean);
    scan.summary = `${message} ${checked.length} of ${range.length} checked.`;
    report(checked, scan.summary, true);
  }

  function stop() {
    if (done) return;
    scan.job?.request?.abort();
    finish('Stopped.');
  }

  async function issue() {
    const link = await scan.link;
    if (!link) throw Error(scan.linkError || 'Could not create a NimPlay link for this project.');
    return markdown(scan, link);
  }

  function record(i, result) {
    const { value, detail } = outcome(result, compare);
    const changed = i > 0 && value !== rows[0].value;
    const label = i === 0 ? 'Baseline' : changed ? 'Changed' : 'Same';
    const text = detail ? value + ' · ' + detail : value;
    rows[i] = { id: range[i].id, value, changed, label, text };
    return changed;
  }

  async function search() {
    let compiler;
    try {
      const { source, modules, flags, packages, cases } = (scan.input = snapshot());
      const ids = range.length <= 6 ? range.map((c) => c.id) : [range[0].id, range.at(-1).id];
      scan.link = issueLink(ids, format).catch((error) => {
        scan.linkError = error.message;
      });
      const probes = binary ? bisect(range.length) : range.keys();
      let step = probes.next();
      while (!step.done) {
        const i = step.value;
        compiler = range[i];
        const checked = rows.filter(Boolean);
        report(checked, `Checking Nim ${compiler.id}… · ${checked.length} checked`, false);
        const job = (scan.job = compiler.fork());
        const result = await job.start(source, format, flags, { modules, packages, cases });
        if (done) return;
        if (job.error || !result) throw Error(job.error || 'No compiler result.');
        step = probes.next(record(i, result));
      }
      const first = rows.findIndex((row) => row?.changed);
      finish(
        first > 0
          ? `First change in Nim ${range[first].id} after ${range[first - 1].id}.`
          : binary && range.length > 2
            ? 'Endpoints match. Intermediate versions were skipped.'
            : 'No change found.',
      );
    } catch (error) {
      if (!done) finish(`Incomplete${compiler ? ' at Nim ' + compiler.id : ''}. ${error.message}`);
    }
  }

  return { search, stop, issue };
}
