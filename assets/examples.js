const prelude = 'when not declared(echo):\n  import std/syncio\n\n';

export const examples = {
  squares: prelude + `proc sumSquares(n: int): int =
  result = 0
  for i in 1..n:
    result += i * i

for n in [3, 5, 10]:
  echo n, " -> ", sumSquares(n)
`,
  mandelbrot: prelude + `# Each character counts how long z = z*z + c stays near zero.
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
  automaton: prelude + `# Try -d:rule=90 or -d:rule=110 in Flags.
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
  distance: prelude + `# How many insertions, deletions or substitutions turn a into b?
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
  flags: prelude + `# Try -d:release -d:pilot=Ada in Flags.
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
  version: prelude + `when declared(NimVersion):
  echo NimVersion
else:
  echo "Nimony"
`,
  typo: prelude + `let total = 42
echo totl
`,
  expressions: `import std/syncio

# Nimony: the branches are constructors. No separate tag enum!
type Expr = ref object
  case
  of Number:
    value: int
  of Plus, Times:
    left, right: Expr

proc eval(e: Expr): int =
  case e
  of Number(value): result = value
  of Plus(a, b): result = eval(a) + eval(b)
  of Times(a, b): result = eval(a) * eval(b)

let tree = Times(
  left: Plus(left: Number(value: 2), right: Number(value: 5)),
  right: Number(value: 6))
echo "(2 + 5) * 6 = ", eval(tree)
`,
  errors: `import std/syncio

# Nimony: raise an ErrorCode value, not an exception object.
proc digit(c: char): int {.raises.} =
  if c < '0' or c > '9': raise ValueError
  result = ord(c) - ord('0')

for c in "42?7":
  try:
    let n = digit(c)
    echo c, " squared = ", n * n
  except ErrorCode as err:
    echo c, " -> ", err
`,
  overflow: `import std/syncio

# Nimony: signed operations wrap. Inspect the flag right after '*'.
proc powersOfTen() =
  var n = 1
  for exponent in 1..12:
    {.keepOverflowFlag.}:
      n = n * 10
      if overflowFlag():
        echo "10^", exponent, " overflowed to ", n
        break
    echo "10^", exponent, " = ", n

powersOfTen()
`,
  itinerary: `import std/syncio

# Nimony: the first stop is required, the next one is optional.
type Stop = object
  name: string
  next: nil ref Stop

proc itinerary(first: ref Stop) =
  var current: nil ref Stop = first
  var number = 1
  while current != nil:
    # The guard makes current safe to read. & formats a tuple.
    echo &(number, ". ", current.name)
    current = current.next
    inc number

let summit = (ref Stop)(name: "Summit", next: nil)
let camp = (ref Stop)(name: "Base camp", next: summit)
itinerary((ref Stop)(name: "Village", next: camp))
`,
  bigints: `# Open Packages, search for bigints and click Download.
import pkg/bigints
echo initBigInt(2).pow(100)
`,
  json: `import std/json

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
  wasm: `# Nim's C backend can call into WASI libc.
type ConstVoid {.importc: "const void", nodecl.} = object

proc compare(a, b: ptr ConstVoid): cint {.cdecl.} =
  let x = cast[ptr cint](a)[]
  let y = cast[ptr cint](b)[]
  return cint(cmp(x, y))

proc qsort(data: pointer; count, size: csize_t;
           compare: proc(a, b: ptr ConstVoid): cint {.cdecl.})
  {.importc, header: "<stdlib.h>".}

var samples = [42.cint, -11, 0, 3, 5, -4]
echo "Target: ", hostCPU
echo "Before: ", samples
qsort(addr samples[0], samples.len.csize_t, sizeof(cint).csize_t, compare)
echo "After:  ", samples
`,
  blank: '',
};
