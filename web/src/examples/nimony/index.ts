export const nimonySamples = [
  {
    id: 'expressions',
    title: 'Sum types & pattern matching',
    description:
      'The constructors `Number`, `Plus` and `Times` build a tree. A `case` unpacks the matching fields.',
    expected: '(2 + 5) * 6 = 42',
    task: 'Swap the outer and inner operators. Predict the value before running.',
    source: `import std/syncio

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
  },
  {
    id: 'errors',
    title: 'Catching ErrorCode values',
    description: 'The procedure declares `raises` and sends an `ErrorCode` to the caller for non-digits.',
    expected: '4 squared = 16\n2 squared = 4\n? -> ValueError\n7 squared = 49',
    task: 'Replace `?` with another digit. Which branch runs now?',
    source: `import std/syncio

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
  },
  {
    id: 'overflow',
    title: 'Detecting signed overflow',
    description:
      'Inside `keepOverflowFlag`, inspect the flag immediately after multiplying two signed integers.',
    expected: '10^10 overflowed to 1410065408 (last line)',
    task: 'Double the value instead, extend the loop to 32 iterations and update the labels.',
    source: `import std/syncio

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
  },
  {
    id: 'itinerary',
    title: 'Nullable references',
    description: 'The first stop must exist. The type `nil ref Stop` lets the final link be empty.',
    expected: '1. Village\n2. Base camp\n3. Summit',
    task: 'Insert a stop between Base camp and Summit.',
    source: `import std/syncio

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
  },
];

export const shapes = {
  id: 'shapes',
  title: 'Nimony · Match a shape',
  description:
    'Each branch defines a constructor and its fields. A `case` on a shape binds the dimensions needed for that branch.',
  expected: '9\n10',
  task: 'Add a `Circle` branch to `Shape`. See what happens before you extend `area` to handle the new case.',
  source: `import std/syncio

type Shape = ref object
  case
  of Square:
    side: int
  of Rectangle:
    width, height: int

proc area(shape: Shape): int =
  case shape
  of Square(s): result = s * s
  of Rectangle(w, h): result = w * h

echo area(Square(side: 3))
echo area(Rectangle(width: 2, height: 5))
`,
};
