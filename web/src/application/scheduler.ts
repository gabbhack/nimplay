import * as Effect from 'effect/Effect';

interface Ticket {
  cost: number;
  start: () => void;
}

// Reserve before downloading. An SMP guest occupies the entire device.
export class Scheduler {
  private readonly capacity: 1 | 2;
  private available: number;
  private readonly waiting: Ticket[] = [];

  constructor(capacity: 1 | 2) {
    this.available = this.capacity = capacity;
  }

  private schedule() {
    while (this.waiting[0] && this.waiting[0].cost <= this.available) {
      const job = this.waiting[0];
      this.waiting.shift();
      this.available -= job.cost;
      job.start();
    }
  }

  acquire(smp: boolean) {
    // Register cleanup before waiting so interruption cannot lose a granted slot.
    return Effect.acquireRelease(
      Effect.sync(() => {
        let start!: () => void;
        const promise = new Promise<void>((resolve) => {
          start = resolve;
        });
        const ticket = { cost: smp ? this.capacity : 1, start };
        this.waiting.push(ticket);
        this.schedule();
        return { promise, ticket };
      }),
      ({ ticket }) =>
        Effect.sync(() => {
          const index = this.waiting.indexOf(ticket);
          if (index >= 0) this.waiting.splice(index, 1);
          else this.available += ticket.cost;
          this.schedule();
        }),
    ).pipe(Effect.flatMap(({ promise }) => Effect.promise(() => promise)));
  }
}
