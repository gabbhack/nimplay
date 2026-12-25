import type { ProjectState } from '../../domain/project.ts';

const prelude = 'when not declared(echo):\n  import std/syncio\n\n';

export const basics = [
  {
    id: 'squares',
    title: 'Sum of squares',
    description: 'A procedure starts with a zero-valued `result`. The range `1..n` includes both endpoints.',
    expected: '3 -> 14\n5 -> 55\n10 -> 385',
    task: 'Add `0` to the input array. How many times does the loop run?',
    source:
      prelude +
      `proc sumSquares(n: int): int =
  result = 0
  for i in 1..n:
    result += i * i

for n in [3, 5, 10]:
  echo n, " -> ", sumSquares(n)
`,
  },
  {
    id: 'mandelbrot',
    title: 'ASCII Mandelbrot set',
    description:
      'Each orbit starts at zero. Denser characters mark points that stay near the origin longer. An `@` means the orbit stayed inside the limit for all 32 checks.',
    expected: 'A 41 × 21 image with a solid core of @ characters.',
    task: 'Change the iteration limit from `32` to `8`. Watch the edges of the set.',
    source:
      prelude +
      `# Each character counts how long z = z*z + c stays near zero.
proc shade(cx, cy: float): char =
  var x = 0.0
  var y = 0.0
  for i in 0..<32:
    if x*x + y*y > 4.0:
      return " .:-=+*#"[min(i, 7)]
    let next = x*x - y*y + cx
    y = 2.0*x*y + cy
    x = next
  result = '@'

for row in -10..10:
  var line = ""
  for col in -30..10:
    line.add shade(float(col) / 15.0, float(row) / 9.0)
  echo line
`,
  },
  {
    id: 'automaton',
    title: 'Cellular automaton',
    description: 'Each triplet of cells picks one bit of `rule`. A separate array holds the next generation.',
    expected: 'Rule 30 followed by 21 rows of cells.',
    task: 'Set `-d:rule=90` in **Flags**. Where does the symmetry come from?',
    source:
      prelude +
      `# Try -d:rule=90 or -d:rule=110 in Flags.
# Each bit of the rule maps a neighbourhood of 3 cells to 1 cell.
const rule {.intdefine.}: int = 30
var cells: array[43, int]
cells[21] = 1
echo "Rule ", rule
for generation in 0..20:
  var line = ""
  var next = cells
  for i in 1..41:
    line.add " #"[cells[i]]
    let pattern = cells[i-1] * 4 + cells[i] * 2 + cells[i+1]
    next[i] = (rule shr pattern) and 1
  echo line
  cells = next
`,
  },
  {
    id: 'distance',
    title: 'Edit distance',
    description:
      'Each row records the cheapest edits between prefixes. `diagonal` preserves the old value before the next write.',
    expected: 'kitten -> kitten: 0\nkitten -> sitting: 3\nkitten -> kitchen: 2\nkitten -> kite: 2',
    task: 'Add the empty string to the test cases. Predict its distance from `kitten`.',
    source:
      prelude +
      `# How many insertions, deletions or substitutions turn a into b?
proc distance(a, b: string): int =
  var row = newSeq[int](b.len + 1)
  for j in 0..b.len: row[j] = j
  for i in 1..a.len:
    var diagonal = row[0]
    row[0] = i
    for j in 1..b.len:
      let above = row[j]
      let cost = if a[i-1] == b[j-1]: 0 else: 1
      row[j] = min(diagonal + cost, 1 + min(above, row[j-1]))
      diagonal = above
  result = row[b.len]

for word in ["kitten", "sitting", "kitchen", "kite"]:
  echo "kitten -> ", word, ": ", distance("kitten", word)
`,
  },
  {
    id: 'flags',
    title: 'Compiler flags',
    description:
      'Read compile-time settings with `defined` and give a string constant a configurable default with `strdefine`.',
    expected: 'With default flags, Pilot: guest, release: false, danger: false.',
    task: 'Try `-d:release -d:pilot=Ada` in **Flags** and compare the results.',
    source:
      prelude +
      `# Try -d:release -d:pilot=Ada in Flags.
const pilot {.strdefine.}: string = "guest"
echo "Pilot: ", pilot
echo "release: ", defined(release)
echo "danger: ", defined(danger)

# In Run mode, Nim also passes the optimization level to Clang.
when declared(NimVersion):
  echo "Optimize for speed: ", compileOption("opt", "speed")
  echo "Optimize for size: ", compileOption("opt", "size")
  echo "Bounds checks: ", compileOption("boundChecks")
`,
  },
  {
    id: 'version',
    title: 'Compiler version',
    description:
      'A `when` branch is chosen at compile time. Only one branch needs the `NimVersion` constant.',
    expected: 'The selected Nim version or Nimony.',
    task: 'Select two versions in **Run** mode, then use **Diff**.',
    source:
      prelude +
      `when declared(NimVersion):
  echo NimVersion
else:
  echo "Nimony"
`,
  },
  {
    id: 'typo',
    title: 'Fix a typo',
    description:
      'The misspelled identifier deliberately triggers a diagnostic. Check which source token the compiler highlights.',
    expected: 'An error for totl. After the fix, 42.',
    task: 'Accept the suggested replacement for `totl` and run again.',
    source:
      prelude +
      `let total = 42
echo totl
`,
  },
];

export const json = {
  id: 'json',
  title: 'Planets from JSON',
  description: 'The loop reads a number from each JSON object with `getInt` and skips planets without moons.',
  expected: 'Earth: 1\nMars: 2\nTotal moons: 3',
  task: 'Add another planet to the JSON array and check the new total.',
  source: `import std/json

let nightSky = parseJson("""[
  {"name": "Mercury", "moons": 0},
  {"name": "Earth",   "moons": 1},
  {"name": "Mars",    "moons": 2}
]""")

var total = 0
for planet in nightSky:
  let moons = planet["moons"].getInt()
  total += moons
  if moons > 0:
    echo planet["name"].getStr(), ": ", moons
echo "Total moons: ", total
`,
};

export const greeting = {
  id: 'modules',
  title: 'Basics · A three-file greeting',
  description:
    'Start in `main.nim`, follow the import to `lib/greeter.nim` and find `pilot` in `lib/crew.nim`. The star exports a name for other modules.',
  expected: 'Welcome aboard, Ada!',
  task: 'Clear `-d:pilot=Ada` in **Flags**, then run again. Which file supplies the default name?',
  flags: '-d:pilot=Ada',
  source: `import lib/greeter
echo greeting()
`,
  modules: [
    [
      'lib/greeter.nim',
      `import crew

proc greeting*(): string =
  "Welcome aboard, " & pilot & "!"
`,
    ],
    [
      'lib/crew.nim',
      `const pilot* {.strdefine.} = "guest"
`,
    ],
  ] satisfies ProjectState['modules'],
};
