export const arc = {
  id: 'arc',
  title: 'Memory management · Inspect ARC',
  description:
    'Generate the ARC expansion of `showCopy`. The original sequence is read after the assignment, so the compiler must preserve it. Look for cleanup in `finally`.',
  expected: 'A call to =copy followed by =destroy calls.',
  task: 'Replace the last echo with `echo copy.len`. Generate again. Which copy can the compiler eliminate?',
  source: `proc showCopy(word: string) =
  var words = @[word]
  var copy = words
  copy.add "two"
  echo words.len, " -> ", copy.len

showCopy("one")
`,
};
