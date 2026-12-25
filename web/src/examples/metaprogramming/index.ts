export const tiles = {
  id: 'tiles',
  title: 'Metaprogramming · Count tiles at compile time',
  description:
    'Each row adds one more tile than the previous row. A `static` assertion checks the shape, then Nim evaluates `triangle` to initialize a constant.',
  expected: '9 rows need 45 tiles',
  task: 'Set `-d:rows=0` in **Flags**. Where does compilation stop? Restore a positive row count to run the program.',
  flags: '-d:rows=9',
  source: `func triangle(n: int): int =
  for row in 1..n:
    result += row

const rows {.intdefine.} = 4
static:
  doAssert rows > 0, "rows must be positive"

const tiles = triangle(rows)
echo rows, " rows need ", tiles, " tiles"
`,
};
