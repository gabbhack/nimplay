export const macro = {
  id: 'macro',
  title: 'Macros · Expand a block twice',
  description:
    'Choose **Generate** to inspect `twice`. The macro receives a block of syntax. Each backtick pair inside `quote do` inserts that block into the generated code.',
  expected: 'inc counter, 1\ninc counter, 1',
  task: 'Switch to **Run** to check the counter. Add a third copy of the block and inspect the expansion again.',
  source: `import std/macros

macro twice(body: untyped): untyped =
  result = quote do:
    \`body\`
    \`body\`

var counter = 0
twice:
  inc counter
echo counter
`,
};
