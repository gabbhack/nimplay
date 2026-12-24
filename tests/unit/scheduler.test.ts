import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Effect from 'effect/Effect';
import { Scheduler } from '../../web/src/application/scheduler.ts';

void test('cancelling the first queued SMP job wakes the next job without freeing a running slot', async () => {
  const scheduler = new Scheduler(2);
  const started: string[] = [];
  const begin = (name: string, smp = false) => {
    const controller = new AbortController();
    const done = Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          yield* scheduler.acquire(smp);
          started.push(name);
          yield* Effect.never;
        }),
      ),
      { signal: controller.signal },
    );
    return () => {
      controller.abort();
      return done;
    };
  };
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const first = begin('first'),
    smp = begin('smp', true),
    next = begin('next'),
    last = begin('last');
  await tick();
  assert.deepEqual(started, ['first']);
  await smp();
  await tick();
  assert.deepEqual(started, ['first', 'next']);
  await first();
  await tick();
  assert.deepEqual(started, ['first', 'next', 'last']);
  await Promise.all([next(), last()]);
  await Effect.runPromise(Effect.scoped(scheduler.acquire(true)));
});
