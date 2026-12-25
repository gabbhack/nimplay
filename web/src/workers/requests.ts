import type { WorkerRequest } from './protocol.ts';
import { validateInputs } from '../domain/project.ts';

export type Job = Extract<WorkerRequest, { type: 'compile' }>['payload'];

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const array = (value: unknown): value is unknown[] => Array.isArray(value);
const optionalBoolean = (value: unknown) => value === undefined || typeof value === 'boolean';

// Check handles and structure here. Mounting still validates the actual paths.
export function isJob(job: unknown): job is Job {
  if (!record(job)) return false;
  const { engine, bridgeVersion, packageC, source, format, files, options, project } = job;
  if (
    (engine !== 'Nim' && engine !== 'Nimony') ||
    (bridgeVersion !== undefined &&
      (typeof bridgeVersion !== 'number' || !Number.isSafeInteger(bridgeVersion) || bridgeVersion < 1)) ||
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
        (linux.mode === 'single' || linux.mode === 'threads' || linux.mode === 'smp') &&
        optionalBoolean(linux.display) &&
        optionalBoolean(linux.audio))) &&
    (target === undefined || typeof target === 'string') &&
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
            (p.sha === undefined || typeof p.sha === 'string') &&
            array(p.files) &&
            p.files.every((f) => record(f) && typeof f.path === 'string' && f.data instanceof Blob),
        )))
  );
}
