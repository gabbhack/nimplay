export const wordSize = {
  id: 'linux-layout', title: 'WASI vs Linux · Native integers',
  description: 'Both panes use the same Nim compiler. **WASI** builds WebAssembly with Clang. **Linux** builds an ARM64 executable with TinyCC. The target determines the size of `int`.',
  expected: 'wasm32: 32-bit int\narm64: 64-bit int',
  task: 'Replace `int` with `int32`, then with `pointer`. Compare the two panes.',
  source: `echo hostCPU, ": ", sizeof(int) * 8, "-bit int"
`,
};

export const sdlWindow = {
  id: 'linux-sdl', title: 'Linux · SDL2 window',
  description: 'Load SDL2 from the guest filesystem using `dynlib`. This example draws with the software renderer. Click the display and press a key to exit early.',
  expected: 'Window closed',
  task: 'Change the RGB values in `SDL_SetRenderDrawColor` and run again.',
  source: `{.push dynlib: "libSDL2-2.0.so.0", importc, cdecl.}
proc SDL_Init(flags: uint32): cint
proc SDL_CreateWindow(title: cstring; x, y, w, h, flags: cint): pointer
proc SDL_CreateRenderer(window: pointer; index, flags: cint): pointer
proc SDL_SetRenderDrawColor(renderer: pointer; r, g, b, a: uint8): cint
proc SDL_RenderClear(renderer: pointer): cint
proc SDL_RenderPresent(renderer: pointer)
proc SDL_PollEvent(event: pointer): cint
proc SDL_Delay(ms: uint32)
proc SDL_Quit()
{.pop.}

doAssert SDL_Init(32) == 0 # SDL_INIT_VIDEO
let window = SDL_CreateWindow("NimPlay", 0, 0, 480, 240, 4)
doAssert window != nil
let renderer = SDL_CreateRenderer(window, -1, 1)
doAssert renderer != nil

discard SDL_SetRenderDrawColor(renderer, 48, 150, 210, 255)
discard SDL_RenderClear(renderer)
SDL_RenderPresent(renderer)
var event: array[16, uint64]
block listen:
  for tick in 0..<200:
    while SDL_PollEvent(addr event) != 0:
      if (event[0] and 0xffffffff'u64) in [0x100'u64, 0x300'u64]:
        break listen # SDL_QUIT or SDL_KEYDOWN
    SDL_Delay(25)
SDL_Quit()
echo "Window closed"
`,
};
