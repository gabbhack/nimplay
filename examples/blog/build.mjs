import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { precompile } from '../../tools/precompile.mjs';

const mirror = resolve('build/sdk-site');
const versions = readdirSync(join(mirror, 'sdk'));
if (versions.length !== 1) throw Error('Build one SDK candidate first.');
const tag = readFileSync(join(mirror, 'sdk', versions[0], 'embed-snippet.txt'), 'utf8').trim();
const local = process.argv.includes('--local');
const prepare = process.argv.includes('--prepare');
const output = resolve(local ? 'build/blog-local' : 'build/blog');
const root = mkdtempSync(join(tmpdir(), 'nimplay-hugo-'));
try {
  cpSync(import.meta.dirname, root, { recursive: true });
  writeFileSync(join(root, 'tag.html'), tag);
  execFileSync('hugo', ['--source', root], { stdio: 'inherit' });
  const article = join(root, 'public/index.html');
  const html = readFileSync(article, 'utf8');
  if (!html.includes(tag)) throw Error('Missing layout tag.');
  let snippet = tag;
  const programs = join(root, 'programs');
  if (prepare) {
    await precompile(join(root, 'manifest.json'), programs);
    snippet = readFileSync(join(programs, 'snippet.txt'), 'utf8')
      .trim()
      .replace('data-examples="/programs/"', 'data-examples="/guide/programs/"');
  }
  mkdirSync(output, { recursive: true });
  if (local) {
    const path = join(output, 'mirror');
    if (!existsSync(path)) symlinkSync(mirror, path, 'dir');
    snippet = snippet
      .replace(/src="[^"]+"/, 'src="/mirror/sdk/' + versions[0] + '/nimplay-embed.min.js"')
      .replace(/\sdata-artifacts="[^"]+"/, '');
  }
  const page = prepare ? html : html.replace(' data-nim-example="greeting"', '');
  writeFileSync(article, page.replace(tag, snippet));
  const target = join(output, 'guide');
  if (prepare) {
    for (const name of readdirSync(programs)) {
      if (name !== 'licenses' && !/^[a-f0-9]{64}\.(wasm|json)$/.test(name)) continue;
      const from = join(programs, name);
      const to = join(target, 'programs', name);
      if (name !== 'licenses' && existsSync(to)) {
        if (!readFileSync(to).equals(readFileSync(from))) throw Error('Conflicting immutable file ' + name);
        continue;
      }
      cpSync(from, to, { recursive: true });
    }
  }
  cpSync(join(root, 'public'), target, { recursive: true });
} finally {
  rmSync(root, { recursive: true, force: true });
}
