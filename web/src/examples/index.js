import { basics, json, greeting } from './basics/index.js';
import { macro } from './macros/index.js';
import { arc } from './memory-management/index.js';
import { generics } from './generics/index.js';
import { tiles } from './metaprogramming/index.js';
import { bigints, bitMask } from './packages/index.js';
import { nimonySamples, shapes } from './nimony/index.js';
import { comparisons } from './nimony/compare.js';
import { wasm, layout } from './wasm/index.js';
import { studio } from './linux/studio.js';
import { paint, balls, life, calculator, mandelbrot } from './linux/graphics.js';
import { wordSize, sdlWindow } from './linux/index.js';

const nim = { id: '2.4.4', format: 'run' };
const linux = { mode: 'single', display: false, audio: false };
const nimony = { id: 'nimony-0.6.5', format: 'run' };

function graphical(lesson, mode = 'single') {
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
export const groups = [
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
