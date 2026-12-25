import { denseArray, record, optionalBoolean, optionalString } from '../workers/requests.ts';
import { packageRef } from '../domain/selection.ts';
import {
  PackageFailure,
  registryIndex,
  validPath,
  type PackageEntry,
  type RegistryRecord,
} from '../domain/packages.ts';
import { manifest } from '../domain/nimble.ts';
import {
  resourcePath,
  nimFile,
  manifestFile,
  sourceFiles,
  type Metadata,
} from '../domain/package-resources.ts';

function registryRecord(value: unknown): value is RegistryRecord {
  return (
    record(value) &&
    typeof value.name === 'string' &&
    optionalString(value.url) &&
    optionalString(value.method) &&
    optionalString(value.subdir) &&
    optionalString(value.description) &&
    optionalString(value.alias) &&
    (value.tags === undefined ||
      (denseArray(value.tags) && value.tags.every((tag) => typeof tag === 'string')))
  );
}

export async function registry(signal: AbortSignal) {
  const response = await get(`${raw}/nim-lang/packages/master/packages.json`, signal);
  const items: unknown = await response.json();
  if (!Array.isArray(items)) throw Error('Invalid package registry.');
  return registryIndex(items.filter(registryRecord));
}

function readTree(value: unknown) {
  if (
    !record(value) ||
    typeof value.sha !== 'string' ||
    !optionalBoolean(value.truncated) ||
    !denseArray(value.tree)
  )
    throw Error('Invalid Git tree.');
  const entries: Metadata[] = [];
  for (const file of value.tree) {
    if (
      !record(file) ||
      typeof file.path !== 'string' ||
      typeof file.type !== 'string' ||
      !optionalString(file.mode) ||
      (file.size !== undefined && typeof file.size !== 'number')
    )
      throw Error('Invalid Git tree entry.');
    if (file.type === 'blob' && file.mode !== '120000') entries.push({ path: file.path, size: file.size });
  }
  return { sha: value.sha, truncated: value.truncated, entries };
}

function readListing(value: unknown) {
  if (
    !record(value) ||
    !optionalString(value.type) ||
    !optionalString(value.name) ||
    !optionalString(value.version) ||
    !denseArray(value.files)
  )
    throw Error('Invalid jsDelivr listing.');
  const entries: Metadata[] = [];
  for (const file of value.files) {
    if (
      !record(file) ||
      typeof file.name !== 'string' ||
      typeof file.hash !== 'string' ||
      (file.size !== undefined && typeof file.size !== 'number')
    )
      throw Error('Invalid jsDelivr file.');
    if (file.name.startsWith('/'))
      entries.push({ path: file.name.slice(1), size: file.size, hash: file.hash });
  }
  return { type: value.type, name: value.name, version: value.version, entries };
}

interface Listing {
  base: string;
  sha?: string | undefined;
  cdn?: boolean;
  tag?: string | undefined;
  entries: Metadata[];
}

// GitHub's archive endpoint doesn't allow cross-origin fetches. Its Git
// Trees API, raw files and jsDelivr's flat file listings do.
const raw = 'https://raw.githubusercontent.com';
const commit = /^[a-f0-9]{40}$/;
const trees = new Map<string, Listing>();
const encoder = new TextEncoder();

function rateLimit({ headers, status }: Response) {
  const limit = headers.get('x-ratelimit-limit');
  const exhausted = headers.get('x-ratelimit-remaining') === '0';
  const retry = Number(headers.get('retry-after'));
  if (!exhausted && status !== 429 && !retry) return;
  const seconds = retry || Number(headers.get('x-ratelimit-reset')) - Date.now() / 1000;
  const delay = seconds > 0 ? ` Retry in ${Math.ceil(seconds / 60)} min.` : '';
  const quota = exhausted && limit ? ` (${limit}/${limit})` : '';
  return `GitHub API rate limit reached${quota} (HTTP ${status}).${delay}`;
}

async function get(url: string, signal: AbortSignal, cache: RequestCache = 'default') {
  const options: RequestInit = { signal, cache, credentials: 'omit', referrerPolicy: 'no-referrer' };
  // One interrupted GET shouldn't discard hundreds of already fetched files.
  // Do not retry cancellation, HTTP errors or failed checksum checks.
  const response = await fetch(url, options).catch((error: unknown) => {
    if (signal.aborted || !(error instanceof TypeError)) throw error;
    return fetch(url, options);
  });
  if (!response.ok) {
    const detail = url.startsWith('https://api.github.com/') && rateLimit(response);
    const cdn: unknown =
      url.startsWith('https://data.jsdelivr.com/') && (await response.json().catch(() => null));
    const reason =
      cdn && typeof cdn === 'object' && 'message' in cdn && typeof cdn.message === 'string'
        ? cdn.message.slice(0, 200)
        : url;
    throw Object.assign(new PackageFailure(detail || `HTTP ${response.status}: ${reason}`, 'Retry'), {
      status: response.status,
    });
  }
  return response;
}

async function cdnFiles(repo: string, signal: AbortSignal, ref?: string): Promise<Listing> {
  if (!('subtle' in crypto)) throw Error('jsDelivr verification requires HTTPS or localhost.');
  const target = `${repo}@${ref || 'HEAD'}`;
  const response = await get(`https://data.jsdelivr.com/v1/packages/gh/${target}?structure=flat`, signal);
  const { type, name, version, entries } = readListing(await response.json());
  // Never substitute HEAD or a semver range for a requested Git ref. For
  // tags and commits also read the bytes from the exact ref on GitHub.
  if (
    ref &&
    (type !== 'gh' ||
      name?.toLowerCase() !== repo.toLowerCase() ||
      (version !== ref && version !== ref.replace(/^[vV]/, '')))
  ) {
    throw Error('jsDelivr returned a different repository or version.');
  }
  const sha = ref && commit.test(ref) ? ref : undefined;
  return {
    base: ref ? `${raw}/${repo}/${sha || 'refs/tags/' + ref}` : `https://cdn.jsdelivr.net/gh/${target}`,
    sha,
    cdn: true,
    tag: sha ? undefined : ref,
    entries,
  };
}

function remember(repo: string, result: Listing) {
  // Cache only successful immutable resolutions. A retry of HEAD or a tag
  // still resolves it afresh. Bound memory even for very large repositories.
  if (result.sha && result.entries.length <= 8192) {
    if (trees.size >= 16) {
      const oldest = trees.keys().next();
      if (!oldest.done) trees.delete(oldest.value);
    }
    trees.set(`${repo}@${result.sha}`, result);
  }
  return result;
}

async function repositoryFiles(repo: string, signal: AbortSignal, revision?: string, ref?: string) {
  if (revision?.startsWith('cdn-')) {
    if (ref) throw Error('A Git ref cannot use an unversioned jsDelivr pin.');
    return cdnFiles(repo, signal);
  }
  if (revision?.startsWith('tag-')) {
    // A selected tag may later be just a transitive dependency, without a
    // matching root selection. The immutable pin still needs the exact tag.
    const tag = revision.slice(4, revision.indexOf(':'));
    if (!packageRef.test(tag) || commit.test(tag)) throw Error('Invalid jsDelivr tag.');
    return cdnFiles(repo, signal, tag);
  }
  const target = revision || ref || 'HEAD';
  const immutable = commit.test(target);
  const key = `${repo}@${target}`;
  const cached = immutable && trees.get(key);
  if (cached) return cached;

  async function fallback(reason: string) {
    try {
      return remember(repo, await cdnFiles(repo, signal, revision || ref));
    } catch (error) {
      signal.throwIfAborted();
      throw new PackageFailure(
        `${reason} jsDelivr fallback failed: ${error instanceof Error ? error.message : String(error)}`,
        'Retry',
      );
    }
  }

  let response;
  try {
    response = await get(
      `https://api.github.com/repos/${repo}/git/trees/${target}?recursive=1`,
      signal,
      immutable ? 'force-cache' : 'default',
    );
  } catch (error) {
    if (
      !(error instanceof PackageFailure) ||
      !('status' in error) ||
      (error.status !== 403 && error.status !== 429)
    )
      throw error;
    return fallback(error.message);
  }
  const { entries, sha, truncated } = readTree(await response.json());
  if (truncated || !commit.test(sha)) throw Error('Incomplete Git tree.');
  if (revision && sha !== revision) {
    // A CDN commit pin may outlive its direct selection. Verify that exact commit.
    const reason = 'GitHub returned a different revision.';
    if (immutable && (!ref || revision === ref)) return fallback(reason);
    throw Error(reason);
  }
  return remember(repo, { base: `${raw}/${repo}/${sha}`, sha, entries });
}

async function listingPin(paths: Metadata[], tag?: string) {
  const entries = paths.map((f) => [f.path, f.hash]);
  const listing = JSON.stringify(tag ? [tag, entries] : entries);
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(listing));
  return (
    (tag ? `tag-${tag}:` : 'cdn-') +
    Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  );
}

async function readFile({ base, cdn }: Listing, file: Metadata, signal: AbortSignal) {
  if (file.size === undefined || !Number.isSafeInteger(file.size) || file.size < 0)
    throw Error(`Invalid file size: ${file.path}`);
  const response = await get(`${base}/${file.path}`, signal);
  const data = await response.blob();
  if (data.size !== file.size) throw Error(`Incomplete download: ${file.path}`);
  if (cdn) {
    const digest = await crypto.subtle.digest('SHA-256', await data.arrayBuffer());
    const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
    if (hash !== file.hash) throw Error(`Checksum mismatch: ${file.path}`);
  }
  return data;
}

export async function sources(
  { repo, prefix = '', name }: PackageEntry,
  signal: AbortSignal,
  revision?: string,
  ref?: string,
) {
  if (!repo) throw Error('Only GitHub git repositories are supported.');
  const listing = await repositoryFiles(repo, signal, revision, ref);
  const entries = listing.entries.filter(({ path }) => path.startsWith(prefix));
  let paths = entries.filter(({ path }) => resourcePath(path));
  const read = (file: Metadata, signal: AbortSignal) => readFile(listing, file, signal);
  let { sha } = listing;
  if (!sha) {
    // Check the entire listing before reading even the manifest: installExt
    // can name arbitrary resources. Legacy pins covered only .nim/.nimble;
    // never add files to those projects that their authors didn't pin.
    paths.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    sha = await listingPin(paths, listing.tag);
    if (revision && sha !== revision) {
      // Older pins excluded paths containing spaces or non-ASCII characters.
      paths = paths.filter((f) => validPath(f.path));
      sha = await listingPin(paths, listing.tag);
    }
    if (revision && sha !== revision && revision.startsWith('cdn-')) {
      paths = paths.filter((f) => nimFile(f.path));
      sha = await listingPin(paths);
    }
    if (revision && sha !== revision) throw Error('jsDelivr listing changed since this package was pinned.');
  }
  const spec = manifestFile(paths, prefix, name);
  const { dir, requires, extensions } = manifest(spec ? await (await read(spec, signal)).text() : '');
  return { sha, requires, read, ...sourceFiles(entries, paths, prefix, name, dir, extensions) };
}
