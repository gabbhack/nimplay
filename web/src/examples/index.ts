import type { Pane, ProjectState } from '../domain/project.ts';
import { basics, json, greeting } from './basics/index.ts';
import { macro } from './macros/index.ts';
import { arc } from './memory-management/index.ts';
import { generics } from './generics/index.ts';
import { tiles } from './metaprogramming/index.ts';
import { bigints, bitMask, rangeValue } from './packages/index.ts';
import { nimonySamples, shapes } from './nimony/index.ts';
import { comparisons } from './nimony/compare.ts';
import { wasm, layout } from './wasm/index.ts';
import { studio } from './linux/studio.ts';
import { paint, balls, life, calculator, mandelbrot } from './linux/graphics.ts';
import { wordSize, sdlWindow } from './linux/index.ts';

export interface Example extends Partial<
  Pick<ProjectState, 'modules' | 'selected' | 'packages' | 'locks' | 'flags'>
> {
  id: string;
  title: string;
  source: string;
  runtime?: string;
  formats?: string;
}
export interface Lesson extends Example {
  description: string;
  expected: string;
  task: string;
}
export interface Group {
  label?: string;
  engine?: 'Nim' | 'Nimony';
  items: (Lesson | (Example & { description?: never }))[];
}

const nim = { id: '2.4.4', format: 'run' };
const linux: NonNullable<Pane['linux']> = { mode: 'single', display: false, audio: false };
const nimony = { id: 'nimony-0.6.5', format: 'run' };

function graphical(lesson: Lesson, mode: 'single' | 'smp' = 'single'): Lesson {
  return {
    ...lesson,
    description:
      lesson.description +
      '\n\nClick the display for keyboard input. Press `Esc` to finish and keep the last frame, or use **Stop** to interrupt.',
    modules: [['studio.nim', studio]],
    selected: [{ ...nim, linux: { ...linux, mode, display: true } }],
  };
}

// Tutorials replace the whole project. Quick examples only replace main.nim.
export const groups: Group[] = [
  {
    label: 'Tutorials · full projects',
    items: [
      { ...greeting, selected: [nim] },
      { ...macro, selected: [{ ...nim, format: 'macro', target: 'twice' }] },
      { ...arc, selected: [{ ...nim, format: 'arc', target: 'showCopy' }] },
      { ...generics, selected: [nim] },
      { ...tiles, selected: [nim] },
      { ...bitMask, selected: [nim] },
      { ...shapes, selected: [nimony] },
      { ...rangeValue, selected: [nimony] },
      { ...layout, selected: [nim] },
    ],
  },
  {
    label: 'Nim vs Nimony · full projects',
    items: comparisons.map((item) => ({ ...item, selected: [nim, nimony] })),
  },
  {
    label: 'Linux ARM64 · full projects',
    items: [
      { ...wordSize, selected: [nim, { ...nim, linux }] },
      { ...sdlWindow, selected: [{ ...nim, linux: { ...linux, display: true } }] },
      graphical(paint),
      graphical(balls),
      graphical(life),
      graphical(calculator),
      graphical(mandelbrot, 'smp'),
    ],
  },
  { label: 'Nim & Nimony', items: basics },
  { label: 'Nimony only', engine: 'Nimony', items: nimonySamples },
  { label: 'Nim only', engine: 'Nim', items: [bigints, json, wasm] },
  { items: [{ id: 'blank', title: 'Empty file', source: '' }] },
];

export const examples: Record<string, string> & { squares: string } = { squares: '' };
for (const { items } of groups) {
  for (const { id, source } of items) examples[id] = source;
}
