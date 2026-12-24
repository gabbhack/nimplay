export const studio = `# Small SDL2 drawing kit. The pixels and event loop live entirely in Nim.
const
  Width* = 800
  Height* = 450
  Top* = 64
  Bottom* = Height - 40 # drawing area: Top ..< Bottom
  Night* = 0x101629'u32
  Panel* = 0x202B45'u32
  Muted* = 0xA9BCD7'u32
  White* = 0xF5F8FF'u32
  Mint* = 0x58E4C4'u32
  Gold* = 0xFFCB69'u32
  Coral* = 0xFF796D'u32
  Lilac* = 0xB99BFF'u32

type
  Color* = uint32
  Rect = object
    x, y, w, h: cint
  EventKind* = enum press, release, motion, keyDown
  Event* = object
    kind*: EventKind
    x*, y*, button*: int
    key*: char
    shift*: bool

{.push dynlib: "libSDL2-2.0.so.0", importc, cdecl.}
proc SDL_Init(flags: uint32): cint
proc SDL_getenv(name: cstring): cstring
proc SDL_CreateWindow(title: cstring; x, y, w, h, flags: cint): pointer
proc SDL_GetWindowSurface(window: pointer): pointer
proc SDL_CreateRGBSurfaceFrom(data: pointer; w, h, depth, pitch: cint;
                              r, g, b, a: uint32): pointer
proc SDL_FillRect(surface: pointer; rect: ptr Rect; color: uint32): cint
proc SDL_UpperBlit(src, srcRect, dest, destRect: pointer): cint
proc SDL_UpdateWindowSurface(window: pointer): cint
proc SDL_PollEvent(event: pointer): cint
proc SDL_GetTicks(): uint32
proc SDL_Delay(ms: uint32)
proc SDL_FreeSurface(surface: pointer)
proc SDL_DestroyWindow(window: pointer)
proc SDL_Quit()
{.pop.}

var
  pixels*: array[Height, array[Width, Color]]
  window, surface: pointer
  started: uint32
  done: bool

proc start*(title: string) =
  doAssert SDL_Init(32) == 0 # SDL_INIT_VIDEO
  window = SDL_CreateWindow(title, 0, 0, Width, Height, 4) # SDL_WINDOW_SHOWN
  doAssert window != nil
  # Keep a canvas between frames. Each pixel is 0x00RRGGBB.
  surface = SDL_CreateRGBSurfaceFrom(addr pixels, Width, Height, 32,
    Width * 4, 0xFF0000, 0x00FF00, 0x0000FF, 0)
  doAssert surface != nil
  started = SDL_GetTicks()

proc present*() =
  let screen = SDL_GetWindowSurface(window)
  doAssert screen != nil
  doAssert SDL_UpperBlit(surface, nil, screen, nil) == 0
  doAssert SDL_UpdateWindowSurface(window) == 0

# Back the guest desktop with the last drawing. Otherwise unmapping the
# SDL window exposes a black desktop while the compositor is still running.
{.push dynlib: "libX11.so.6", importc, cdecl.}
proc XOpenDisplay(name: cstring): pointer
proc XDefaultRootWindow(display: pointer): culong
proc XDefaultDepth(display: pointer; screen: cint): cint
proc XDefaultGC(display: pointer; screen: cint): pointer
proc XCreatePixmap(display: pointer; drawable: culong; w, h, depth: cuint): culong
proc XSetSubwindowMode(display, gc: pointer; mode: cint): cint
proc XCopyArea(display: pointer; src, dest: culong; gc: pointer;
               x, y: cint; w, h: cuint; dx, dy: cint): cint
proc XSetWindowBackgroundPixmap(display: pointer; window, pixmap: culong): cint
proc XCloseDisplay(display: pointer): cint
{.pop.}

proc keepFrame() =
  if SDL_getenv("NIMPLAY_DISPLAY") == nil: return # never change a native desktop
  let display = XOpenDisplay(nil)
  if display == nil: return
  let root = XDefaultRootWindow(display)
  let gc = XDefaultGC(display, 0)
  let depth = XDefaultDepth(display, 0).cuint
  let frame = XCreatePixmap(display, root, Width, Height, depth)
  discard XSetSubwindowMode(display, gc, 1) # IncludeInferiors: include the SDL window
  discard XCopyArea(display, root, frame, gc, 0, 0, Width, Height, 0, 0)
  discard XSetWindowBackgroundPixmap(display, root, frame)
  discard XCloseDisplay(display) # X11 retains the root's reference to the pixmap

proc finish*() =
  keepFrame()
  SDL_FreeSurface(surface)
  SDL_DestroyWindow(window)
  SDL_Quit()

proc elapsed*(): int = int(SDL_GetTicks() - started)

proc running*(): bool =
  SDL_Delay(20) # yield between frames
  not done and elapsed() < 20_000

iterator events*(): Event =
  # SDL2 events share a 56-byte union. Read the common type and the
  # keyboard / mouse fields at their ABI offsets on little-endian ARM64.
  var words {.align: 8.}: array[14, int32]
  while SDL_PollEvent(addr words) != 0:
    case words[0]
    of 0x100: done = true # SDL_QUIT
    of 0x300: # SDL_KEYDOWN: physical scancode at byte 16, keycode at byte 20
      # SDL_SCANCODE_KP_DIVIDE through KP_0 are consecutive. The matching
      # keypad keycodes aren't ASCII, even when Num Lock is on.
      const keypad = "/*-+\\r1234567890"
      if words[4] in 84..98:
        yield Event(kind: keyDown, key: keypad[words[4]-84])
      elif words[4] == 103: # KP_EQUALS
        yield Event(kind: keyDown, key: '=')
      elif words[5] == 27: done = true
      elif words[5] in 1..127:
        yield Event(kind: keyDown, key: char(words[5]), shift: (words[6] and 3) != 0)
    of 0x400..0x402: # SDL_MOUSEMOTION, BUTTONDOWN, BUTTONUP
      let kind = [motion, press, release][words[0] - 0x400]
      yield Event(kind: kind, x: words[5], y: words[6], button: words[4] and 255)
    else: discard

proc inside*(e: Event; x, y, w, h: int): bool =
  e.x in x..<x+w and e.y in y..<y+h

proc box*(x, y, w, h: int; color: Color) =
  var r = Rect(x: x.cint, y: y.cint, w: w.cint, h: h.cint)
  discard SDL_FillRect(surface, addr r, color)

proc disc*(x, y, radius: int; color: Color) =
  var dx = radius
  for dy in 0..radius:
    while dx*dx + dy*dy > radius*radius: dec dx
    box(x-dx, y+dy, 2*dx+1, 1, color)
    if dy > 0: box(x-dx, y-dy, 2*dx+1, 1, color)

# A 5 x 7 pixel alphabet, one byte per column. No font files required.
const
  letters = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ+-*/=.:"
  glyphs = [
    0x3E5149453E, 0x00427F4000, 0x6251494946, 0x2241494936, 0x1814127F10,
    0x2745454539, 0x3E49494932, 0x0101710907, 0x3649494936, 0x264949493E,
    0x7E1111117E, 0x7F49494936, 0x3E41414122, 0x7F4141221C, 0x7F49494941,
    0x7F09090901, 0x3E41495172, 0x7F0808087F, 0x00417F4100, 0x204040403F,
    0x7F08142241, 0x7F40404040, 0x7F020C027F, 0x7F0408107F, 0x3E4141413E,
    0x7F09090906, 0x3E4151215E, 0x7F09192946, 0x2649494932, 0x01017F0101,
    0x3F4040403F, 0x0F3040300F, 0x7F2018207F, 0x6314081463, 0x0304780403,
    0x6151494543, 0x08083E0808, 0x0808080808, 0x142A1C2A14, 0x6010080403,
    0x1414141414, 0x0060600000, 0x0036360000]

proc text*(x, y: int; label: string; color = White; scale = 2) =
  for i, ch in label:
    let index = letters.find(ch)
    if index < 0: continue
    for col in 0..4:
      let bits = glyphs[index] shr (8 * (4-col))
      for row in 0..6:
        if (bits and (1 shl row)) != 0:
          box(x + (i*6+col)*scale, y + row*scale, scale, scale, color)

proc button*(x, y, w, h: int; label: string; color = Panel; ink = White; scale = 2) =
  box(x+5, y, w-10, h, color)
  box(x, y+5, w, h-10, color)
  box(x+2, y+2, w-4, h-4, color)
  text(x+(w-(label.len*6-1)*scale) div 2, y+(h-7*scale) div 2, label, ink, scale)

proc header*(title: string; accent: Color) =
  box(0, 0, Width, Top, Night)
  for i in 0..2: box(24+i*9, 31-i*6, 6, 12+i*6, accent)
  text(64, 22, title, White, 3)

proc footer*(hint: string) =
  box(0, Bottom, Width, Height-Bottom, Night)
  text(24, Height-27, hint, Muted)
  text(680, Height-27, "ESC EXIT", Muted)
`;
