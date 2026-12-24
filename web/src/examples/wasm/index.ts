export const wasm = {
  id: 'wasm',
  title: 'Sorting with WASI libc',
  formats: 'run c cpp nif',
  runtime: 'wasi',
  description: 'Nim can call `qsort` from `<stdlib.h>`. A `cdecl` callback compares two elements.',
  expected: 'Target: wasm32\nBefore: [42, -11, 0, 3, 5, -4]\nAfter:  [-11, -4, 0, 3, 5, 42]',
  task: 'Reverse the comparison in `cmp` to sort in descending order.',
  source: `# Nim's C backend can call into WASI libc.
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
};

export const layout = {
  id: 'wasm-layout',
  title: 'WASM · Measure a record',
  description:
    'Run the code for the **wasm32** target. `sizeof` counts bytes. A pointer and each coordinate occupy four bytes here.',
  expected: 'wasm32: 32-bit pointers\nPoint: 8 bytes',
  task: 'Add a third coordinate. How does the size of a Point change? Remove `--opt:size` and compare the WASM binary sizes.',
  flags: '--opt:size',
  source: `type Point = object
  x, y: int32

echo hostCPU, ": ", sizeof(pointer) * 8, "-bit pointers"
echo "Point: ", sizeof(Point), " bytes"
`,
};
