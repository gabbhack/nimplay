export const comparisons = [
  {
    id: 'vs-echo',
    title: '1. Where does echo come from?',
    description:
      'Both panes compile the same file. `when declared(echo)` checks whether the name is already in scope. Nimony needs an explicit import for console output.',
    expected: 'Nim → echo is in scope\nNimony → echo comes from std/syncio',
    task: 'Remove the import. Which pane still works? Restore the line, run both panes and switch on **Diff**.',
    source: `when declared(echo):
  echo "echo is in scope"
else:
  import std/syncio
  echo "echo comes from std/syncio"
`,
  },
  {
    id: 'vs-errors',
    title: '2. Report an invalid digit',
    description:
      'Nim constructs an exception with a message. Nimony raises a value of type `ErrorCode`. The two branches use the same test for a decimal digit.',
    expected: 'Nim → not a digit\nNimony → ValueError',
    task: 'Replace `?` with a digit. Both panes should now print its numeric value.',
    source: `when not declared(echo): import std/syncio

let input = '?'
when declared(NimVersion):
  proc digit(c: char): int =
    if c < '0' or c > '9':
      raise newException(ValueError, "not a digit")
    result = ord(c) - ord('0')

  try:
    echo digit(input)
  except ValueError as err:
    echo err.msg
else:
  proc digit(c: char): int {.raises.} =
    if c < '0' or c > '9': raise ValueError
    result = ord(c) - ord('0')

  try:
    let value = digit(input)
    echo value
  except ErrorCode as err:
    echo err
`,
  },
  {
    id: 'vs-overflow',
    title: '3. Step past the largest integer',
    description:
      'With checks enabled, Nim raises `OverflowDefect` for signed overflow. Nimony wraps the value and lets you read the overflow flag immediately after the addition.',
    expected: 'Nim → OverflowDefect\nNimony → wrapped to -2147483648',
    task: 'Replace `high(int)` with `high(int) - 1`. Predict what both panes will print.',
    flags: '--checks:on',
    source: `when not declared(echo): import std/syncio

proc addOne(n: int) =
  when declared(NimVersion):
    try:
      echo n + 1
    except OverflowDefect:
      echo "OverflowDefect"
  else:
    {.keepOverflowFlag.}:
      let next = n + 1
      if overflowFlag():
        echo "wrapped to ", next
      else:
        echo next

addOne(high(int))
`,
  },
];
