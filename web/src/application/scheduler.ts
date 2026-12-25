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

  async run<A>(smp: boolean, signal: AbortSignal, work: () => Promise<A>): Promise<A> {
    signal.throwIfAborted();
    let start!: () => void;
    const ready = new Promise<void>((resolve) => {
      start = resolve;
    });
    const ticket = { cost: smp ? this.capacity : 1, start };
    signal.addEventListener('abort', start, { once: true });
    this.waiting.push(ticket);
    this.schedule();
    try {
      await ready;
      signal.removeEventListener('abort', start);
      signal.throwIfAborted();
      return await work();
    } finally {
      // An abort can race admission. Release only if schedule already took the ticket.
      const index = this.waiting.indexOf(ticket);
      if (index >= 0) this.waiting.splice(index, 1);
      else this.available += ticket.cost;
      this.schedule();
    }
  }
}
