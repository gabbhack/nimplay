import type { PackageFile } from '../domain/packages.ts';
import type { WorkerRequest } from './protocol.ts';
import { validateInputs } from '../domain/project.ts';

export type Job = Extract<WorkerRequest, { type: 'compile' }>['payload'];

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const array = (value: unknown): value is unknown[] => Array.isArray(value);
// Structured cloning preserves holes. Array.every would skip them.
export const denseArray = (value: unknown): value is unknown[] => array(value) && !value.includes(undefined);
export const integer = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value);
export const optionalBoolean = (value: unknown) => value === undefined || typeof value === 'boolean';
export const optionalString = (value: unknown) => value === undefined || typeof value === 'string';
export const linuxMode = (mode: unknown) => mode === 'single' || mode === 'threads' || mode === 'smp';
export const packageFile = (file: unknown): file is PackageFile =>
  record(file) && typeof file.path === 'string' && file.data instanceof Blob;

// Never use a filename or command-line argument supplied by the compiler.
export function readNimonyRequest(value: unknown, ids: ReadonlyMap<string, string>) {
  if (record(value)) {
    const { path, include, location } = value;
    if (typeof path === 'string' && typeof include === 'boolean' && optionalString(location)) {
      const id = ids.get(path);
      if (id) return { id, path, include, location };
    }
  }
  throw Error('Invalid Nimony module request.');
}

// Check handles and structure here. Mounting still validates the actual paths.
export function isJob(job: unknown): job is Job {
  if (!record(job)) return false;
  const { engine, bridgeVersion, packageC, source, format, files, options, project } = job;
  if (
    (engine !== 'Nim' && engine !== 'Nimony') ||
    (bridgeVersion !== undefined && (!integer(bridgeVersion) || bridgeVersion < 1)) ||
    !optionalBoolean(packageC) ||
    typeof source !== 'string' ||
    typeof format !== 'string' ||
    !format ||
    !record(files) ||
    !Object.values(files).every((file) => file instanceof ArrayBuffer) ||
    !record(options) ||
    !array(options.defines) ||
    !options.defines.every((d) => typeof d === 'string') ||
    (options.opt !== 'none' && options.opt !== 'size' && options.opt !== 'speed') ||
    !optionalBoolean(options.checks) ||
    !optionalBoolean(options.bounds) ||
    !record(project)
  )
    return false;
  const { linux, target, modules, packages } = project;
  try {
    validateInputs(project.cases);
  } catch {
    return false;
  }
  return (
    (linux === undefined ||
      (record(linux) &&
        linuxMode(linux.mode) &&
        optionalBoolean(linux.display) &&
        optionalBoolean(linux.audio))) &&
    optionalString(target) &&
    (modules === undefined ||
      (array(modules) &&
        modules.every(
          (m) => array(m) && m.length === 2 && typeof m[0] === 'string' && typeof m[1] === 'string',
        ))) &&
    (packages === undefined ||
      (array(packages) &&
        packages.every(
          (p) =>
            record(p) &&
            typeof p.name === 'string' &&
            optionalString(p.sha) &&
            array(p.files) &&
            p.files.every(packageFile),
        )))
  );
}

// Called after isJob has checked the protocol, inputs and binary handles.
export function isSdkJob({ engine, format, project, options }: Job) {
  return (
    engine === 'Nim' &&
    format === 'run' &&
    project.linux === undefined &&
    project.modules === undefined &&
    project.packages === undefined &&
    project.target === undefined &&
    project.cases?.length === 1 &&
    project.cases[0]?.expected === undefined &&
    options.opt === 'none' &&
    !options.defines.length &&
    options.checks === undefined &&
    options.bounds === undefined
  );
}
