export const generics = {
  id: 'generics',
  title: 'Generics · Order a pair',
  description:
    'In `ordered[T]`, both arguments have type `T`. Nim infers it at each call and checks that the type supports `<`.',
  expected: '(2, 8)\n("ant", "bee")',
  task: 'Try two floats. Then mix a string and a number and read the diagnostic.',
  source: `proc ordered[T](a, b: T): (T, T) =
  if a < b: (a, b)
  else: (b, a)

echo ordered(8, 2)
echo ordered("ant", "bee")
`,
};
