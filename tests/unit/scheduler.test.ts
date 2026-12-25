import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scheduler } from '../../web/src/application/scheduler.ts';

void test('cancelling the first queued SMP job wakes the next job without freeing a running slot', async () => {
  const scheduler = new Scheduler(2);
  const started: string[] = [];
  const begin = (name: string, smp = false) => {
    const controller = new AbortController();
    const { signal } = controller;
    const done = scheduler.run(smp, signal, () => {
      started.push(name);
      return new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
    });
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
  await assert.rejects(smp(), { name: 'AbortError' });
  await tick();
  assert.deepEqual(started, ['first', 'next']);
  await first();
  await tick();
  assert.deepEqual(started, ['first', 'next', 'last']);
  await Promise.all([next(), last()]);
  await scheduler.run(true, new AbortController().signal, () => Promise.resolve());
});

void test('abort before admission, during handoff and after completion leaves the next full slot available', async () => {
  const scheduler = new Scheduler(2);
  let starts = 0;
  const run = (controller: AbortController) =>
    scheduler.run(true, controller.signal, () => Promise.resolve(++starts));
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(run(cancelled), { name: 'AbortError' });
  const pending = new AbortController();
  const result = run(pending);
  pending.abort();
  await assert.rejects(result, { name: 'AbortError' });
  assert.equal(starts, 0);
  const completed = new AbortController();
  assert.equal(await run(completed), 1);
  completed.abort();
  assert.equal(await run(new AbortController()), 2);
});
