import type { Input } from '../domain/project.ts';

export function testCase({ input = '', expected = '' } = {}) {
  // Match textarea values when restoring a project with Windows line endings.
  return { input: input.replace(/\r\n?/g, '\n'), expected: expected.replace(/\r\n?/g, '\n') };
}

export class ProgramInputs {
  open = $state(false);
  testing = $state(false);
  rows = $state([testCase()]);
  active = $derived(this.testing || !!this.rows[0]?.input);
  changed?: () => void;

  toggle() {
    this.open = !this.open;
  }

  reset(cases: Input[] = []) {
    this.open = false;
    this.testing = cases[0]?.expected !== undefined;
    this.rows = cases.length ? cases.map(testCase) : [testCase()];
  }

  snapshot(): Input[] {
    if (this.testing) return $state.snapshot(this.rows);
    const input = this.rows[0]?.input;
    return input ? [{ input }] : [];
  }
}
