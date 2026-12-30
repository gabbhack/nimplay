// Reviewed, local examples only. Nim macros and static statements run during compilation.
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { build } from 'esbuild-wasm';
import { chromium } from 'playwright';
import { exampleId, maxWasmBytes, readIndex, toolchainSha256 } from '../web/src/domain/prepared.ts';
import { validateWasm } from '../web/src/domain/wasm-profile.ts';
import { normalizeSource } from '../web/src/embed/source.ts';
import { readSdkCatalog } from '../web/src/infrastructure/catalog.ts';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const escape = (source) => source.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const site = 'build/sdk-site';
const origin = 'http://127.0.0.1:8080';

function inputs(manifest, catalog) {
  const root = dirname(realpathSync(manifest));
  function localPath(name) {
    if (typeof name !== 'string' || !name.split('/').every((part) => /^[\w-][\w.-]*$/.test(part)))
      throw Error('Unsafe local path.');
    const path = realpathSync(join(root, name));
    if (!path.startsWith(root + sep) || !statSync(path).isFile()) throw Error('Not a local file.');
    return path;
  }
  const specs = JSON.parse(decode.decode(readFileSync(manifest)));
  if (!Array.isArray(specs) || !specs.length || specs.length > 1000)
    throw Error('Expected 1 to 1000 examples.');
  const ids = new Set();
  const articles = new Map();
  const examples = specs
    .map((spec) => {
      const { id, nimVersion, source, html } = spec;
      if (typeof id !== 'string' || !exampleId.test(id) || Object.keys(spec).length !== 4)
        throw Error('Invalid example ID or options.');
      if (ids.has(id)) throw Error('Duplicate example ID: ' + id);
      ids.add(id);
      const entry = catalog.find((c) => c.version === nimVersion);
      if (!entry) throw Error(id + ': unavailable Nim version.');
      const path = localPath(html);
      if (!articles.has(path)) articles.set(path, { html: decode.decode(readFileSync(path)), ids: [] });
      articles.get(path).ids.push(id);
      return {
        id,
        nimVersion,
        entry,
        source: normalizeSource(decode.decode(readFileSync(localPath(source)))),
      };
    })
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  return { examples, articles };
}

// Runs inside the local harness. Never attach the parsed article to the live document.
async function checkArticle({ html, ids, defaults }) {
  const { snapshot } = await import('/harness.mjs');
  const doc = new globalThis.DOMParser().parseFromString(html, 'text/html');
  // With scripting enabled, noscript stays in the source tree but its fallback markup is text.
  for (const fallback of doc.querySelectorAll('noscript')) fallback.replaceChildren();
  const scripts = [...doc.scripts].filter((tag) => {
    const src = tag.getAttribute('src')?.trim();
    const url = src && URL.parse(src, doc.baseURI);
    if (!url) return false;
    return (
      url.pathname.endsWith('/nimplay-embed.min.js') ||
      tag.integrity.split(/[\t\n\f\r ]+/).includes(defaults.integrity)
    );
  });
  const auto = scripts[0]?.getAttribute('data-auto') ?? 'true';
  const version = scripts[0]?.getAttribute('data-version') ?? defaults.version;
  if (scripts.length > 1 || !['true', 'false'].includes(auto) || !defaults.versions.includes(version))
    throw Error('Expected at most one Embed tag with valid data-auto and data-version.');

  const unique = new Map();
  const blocks = [];
  for (const element of doc.querySelectorAll('[data-nim-example]')) {
    const id = element.getAttribute('data-nim-example');
    const block =
      element instanceof globalThis.HTMLPreElement &&
      (auto === 'true' || element.closest('nim-play')) &&
      snapshot(element, version);
    const runnable = block && !block.error && defaults.versions.includes(block.version);
    unique.set(id, !unique.has(id) && runnable);
    if (runnable) blocks.push({ id, source: block.source, version: block.version });
  }
  for (const id of ids) if (!unique.get(id)) throw Error(id + ': Final HTML source mismatch.');
  return { auto, version, blocks };
}

// Only the fixture worker gets a fixed wall clock. Leave performance.now and deadlines alone.
function freeze(epoch) {
  const Original = Date;
  globalThis.Date = new Proxy(Original, {
    get(target, key) {
      return key === 'now' ? () => epoch : target[key];
    },
    apply() {
      return new Original(epoch).toString();
    },
    construct(target, args) {
      return new target(...(args.length ? args : [epoch]));
    },
  });
  if (new Date().getTime() !== epoch || Date.now() !== epoch) throw Error('Compiler clock not fixed.');
}

async function generate(browser, harness, worker, { examples, articles }, epoch, defaults) {
  const programs = new Map(),
    entries = [];
  let settings;
  const page = await browser.newPage({ serviceWorkers: 'block', timezoneId: 'UTC', locale: 'en-US' });
  try {
    await page.clock.setFixedTime(epoch);
    const files = new Map();
    for (const { entry } of examples)
      for (const [name, { sha256 }] of Object.entries(entry.files)) {
        const path = '/artifacts/sha256/' + sha256 + '/' + name;
        files.set(path, site + path);
      }
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/')
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Local build</title>' });
      if (url.pathname === '/harness.mjs')
        return route.fulfill({ contentType: 'text/javascript', body: harness });
      if (url.pathname === '/workers/worker.ts')
        return route.fulfill({
          contentType: 'text/javascript',
          body: '(' + freeze + ')(' + epoch + ');\n' + worker,
        });
      const path = files.get(url.pathname);
      return path ? route.fulfill({ path }) : route.abort();
    });
    await page.goto(origin);
    const byId = new Map(examples.map((example) => [example.id, example]));
    for (const article of articles.values()) {
      const { blocks, ...tag } = await page.evaluate(checkArticle, { ...article, defaults });
      for (const { id, source, version } of blocks) {
        const example = byId.get(id);
        if (!example) throw Error(id + ': No entry in the prepared example manifest.');
        if (example.source !== source || example.nimVersion !== version)
          throw Error(id + ': Final HTML source mismatch.');
      }
      if (settings && (tag.auto !== settings.auto || tag.version !== settings.version))
        throw Error('A shared snippet requires matching data-auto and data-version across articles.');
      settings = tag;
    }
    for (const { id, source, nimVersion, entry } of examples) {
      try {
        const base64 = await page.evaluate(
          async ({ source, nimVersion, entry, limit }) => {
            const { sdkInstallations } = await import('/harness.mjs');
            const [installation] = sdkInstallations(
              [entry],
              new URL('/artifacts/sha256/', globalThis.location.href),
              () => {},
            );
            const job = installation.fork();
            const result = await job.start(source, 'wasm', '', {});
            if (!result) throw job.failure ?? Error('Missing compiler result for ' + nimVersion);
            const { compiled, code, truncated, trap, stderr, diagnostics, wasm } = result;
            if (
              compiled !== true ||
              code !== 0 ||
              truncated ||
              trap !== undefined ||
              stderr !== '' ||
              diagnostics.length !== 0 ||
              !(wasm instanceof Blob) ||
              !wasm.size ||
              wasm.size > limit
            ) {
              throw Error(
                [stderr, trap, ...diagnostics.map((d) => JSON.stringify(d))].filter(Boolean).join('\n') ||
                  'Missing or invalid WASM.',
              );
            }
            return new Uint8Array(await wasm.arrayBuffer()).toBase64();
          },
          { source, nimVersion, entry, limit: maxWasmBytes },
        );
        const bytes = Buffer.from(base64, 'base64');
        await WebAssembly.compile(bytes);
        validateWasm(bytes);
        const wasmSha256 = sha(bytes);
        programs.set(wasmSha256, bytes);
        entries.push({
          id,
          sourceSha256: sha(source),
          nimVersion,
          toolchainSha256: await toolchainSha256(entry),
          profile: 'nim-wasi-v1',
          abi: 'wasi_snapshot_preview1',
          wasmSha256,
          wasmBytes: bytes.length,
        });
      } catch (error) {
        throw Error(id + ': ' + error.message, { cause: error });
      }
    }
  } finally {
    await page.context().close();
  }
  const index = { schema: 1, examples: entries };
  readIndex(index);
  return { programs, bytes: Buffer.from(JSON.stringify(index) + '\n'), settings };
}

export async function precompile(manifest, directory) {
  const output = resolve(directory);
  if (!/^[\w-][\w.-]*$/.test(basename(output)) || existsSync(output))
    throw Error('Use a new output directory.');
  const versions = readdirSync(join(site, 'sdk'));
  if (versions.length !== 1) throw Error('Expected one local SDK release.');
  const sdk = join(site, 'sdk', versions[0]);
  const release = JSON.parse(readFileSync(join(sdk, 'release.json')));
  const catalog = readSdkCatalog(release.catalog);
  const input = inputs(manifest, catalog);
  const defaults = {
    version: release.embed.defaultVersion,
    versions: catalog.map((c) => c.version),
    integrity: release.embed.integrity,
  };
  const workers = readdirSync('dist/assets').filter((name) => /^worker-[\w-]+\.js$/.test(name));
  if (workers.length !== 1) throw Error('Expected the full compiler worker from npm run build.');
  const [workerName] = workers;
  const worker = readFileSync(join('dist/assets', workerName), 'utf8');
  const {
    outputFiles: [bundle],
  } = await build({
    stdin: {
      contents:
        "export {sdkInstallations} from './infrastructure/installations.ts';export {snapshot} from './embed/blocks.ts';",
      resolveDir: resolve('web/src'),
    },
    bundle: true,
    platform: 'browser',
    format: 'esm',
    write: false,
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  let result;
  try {
    const buildAt = (epoch) => generate(browser, bundle.text, worker, input, epoch, defaults);
    const epoch = Date.UTC(2020, 0, 1);
    result = await buildAt(epoch);
    for (const time of [epoch, Date.UTC(2021, 5, 1, 12, 34, 56)]) {
      const check = await buildAt(time);
      if (
        !result.bytes.equals(check.bytes) ||
        [...check.programs].some(([digest, program]) => !result.programs.get(digest)?.equals(program))
      )
        throw Error('Non-deterministic program or index.');
    }
  } finally {
    await browser.close();
  }
  const { programs, bytes, settings } = result;
  const metadata = { indexSha256: sha(bytes), indexBytes: bytes.length };
  const attrs = `data-examples="/${basename(output)}/" data-index-sha256="${metadata.indexSha256}" data-index-bytes="${metadata.indexBytes}"`;
  const auto = settings.auto === 'false' ? ' data-auto="false"' : '';
  const snippet = readFileSync(join(sdk, 'embed-snippet.txt'), 'utf8')
    .replace('<script ', `<script ${attrs}${auto} `)
    .replace(/data-version="[^"]+"/, `data-version="${settings.version}"`);
  const article = input.examples
    .map(
      ({ id, source, nimVersion }) =>
        `<nim-play editable version="${nimVersion}"><pre data-nim-example="${id}"><code class="language-nim">${escape(source)}</code></pre></nim-play>`,
    )
    .join('\n');
  mkdirSync(dirname(output), { recursive: true });
  const tmp = mkdtempSync(output + '.');
  try {
    for (const [digest, bytes] of programs) writeFileSync(join(tmp, digest + '.wasm'), bytes);
    writeFileSync(join(tmp, metadata.indexSha256 + '.json'), bytes);
    writeFileSync(join(tmp, 'metadata.json'), JSON.stringify(metadata) + '\n');
    writeFileSync(join(tmp, 'snippet.txt'), snippet);
    writeFileSync(
      join(tmp, 'examples.html'),
      '<!doctype html><meta charset="utf-8">\n' + snippet + '\n' + article + '\n',
    );
    writeFileSync(join(tmp, 'csp.txt'), "connect-src 'self' " + new URL(release.artifactBase).origin + '\n');
    cpSync(join(sdk, 'licenses'), join(tmp, 'licenses'), { recursive: true });
    renameSync(tmp, output);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return metadata;
}

if (import.meta.main) {
  if (process.argv.length !== 4)
    throw Error('Usage: node tools/precompile.mjs manifest.json new-output-directory');
  console.log(await precompile(process.argv[2], process.argv[3]));
}
