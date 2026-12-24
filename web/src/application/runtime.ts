import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import { RegistryService, Storage, Transport } from './packages.ts';
import { registry, sources } from '../infrastructure/package-files.ts';
import { openPackageStorage } from '../infrastructure/package-storage.ts';

export const runtime = ManagedRuntime.make(
  Layer.mergeAll(
    Layer.succeed(RegistryService, registry),
    Layer.succeed(Transport, sources),
    Layer.scoped(
      Storage,
      Effect.acquireRelease(Effect.promise(openPackageStorage), (db) => Effect.sync(() => db.close())),
    ),
  ),
);
