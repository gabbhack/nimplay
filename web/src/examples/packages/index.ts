import type { ProjectState } from '../../domain/project.ts';

const nimvcl = '834e15fe607f00aaf1a34b13fd0e6dbb7735ba0b';
const sdl3 = '32112b94786a0130e9726a099696eaeaa35bc11e';

export const rangeValue = {
  id: 'range-value',
  title: 'Nimony · A range from a package',
  description:
    'Open **Packages** and download `nimvcl` with its `sdl3` dependency. Both revisions are pinned. The position stays between the lower and upper limits.',
  expected: '100',
  task: 'Set the position to -1. Which value does the control keep?',
  packages: [`nimvcl@${nimvcl}`],
  locks: { nimvcl, sdl3 },
  source: `import std/syncio, pkg/nimvcl/controls/rangevalue

var r = initRange(0, 100, 3)
discard r.setPos(150)
echo r.pos
`,
};

export const bigints = {
  id: 'bigints',
  title: 'Big integers (Nim package)',
  description:
    'Use **Packages** to download `bigints` first. `pkg/` looks for the library outside the project.',
  expected: '1267650600228229401496703205376',
  task: 'Raise 2 to the power 128. Does the answer fit in a 64-bit integer?',
  source: `# Open Packages, search for bigints and click Download.
import pkg/bigints
echo initBigInt(2).pow(100)
`,
};

export const bitMask = {
  id: 'bit-mask',
  title: 'Packages · A 128-bit mask',
  description:
    'Open **Packages** and download `bigints` if it is missing. The helper computes a mask of n ones by subtracting one from a power of two.',
  expected: '340282366920938463463374607431768211455',
  task: 'Change the width in `main.nim` to 8. Why does the mask equal 255?',
  packages: ['bigints'],
  source: `import masks
echo mask(128)
`,
  modules: [
    [
      'masks.nim',
      `import pkg/bigints

proc mask*(bits: int): string =
  $(initBigInt(2).pow(bits) - initBigInt(1))
`,
    ],
  ] satisfies ProjectState['modules'],
};
