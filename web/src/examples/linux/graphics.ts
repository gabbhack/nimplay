export const paint = {
  id: 'linux-paint',
  title: 'Linux · Paint',
  description:
    'Drag to draw on the rainbow. Pick a color and a brush size. Choose **E** or drag with the right button to erase. **Clear** starts a blank canvas.',
  expected: 'Paint closed',
  task: 'Replace a color in `colors`. Why does `steps` depend on the brush radius?',
  source: String.raw`import studio

const
  paper = 0xFFF9EC'u32
  colors = [Night, 0x5564DB'u32, 0x9652DF'u32, 0xED528E'u32,
            Coral, Gold, 0x00AC93'u32, 0x22A0E9'u32, paper]
  sizes = [4, 10, 20]
var ink = 1
var size = 1

proc tools() =
  header("PAINT", Coral)
  for i, color in colors:
    let x = 186 + 42*i
    if i == ink: disc(x, 32, 19, White)
    elif i == 0: disc(x, 32, 16, Muted)
    disc(x, 32, 15, color)
    if i == colors.high: text(x-5, 25, "E", Night)
  for i, radius in sizes:
    let x = 568 + i*38
    if i == size: disc(x, 32, 17, Panel)
    disc(x, 32, radius div 2 + 1, White)
  button(684, 12, 96, 40, "CLEAR")
  footer("DRAG TO DRAW    E OR RIGHT DRAG ERASES    C CLEARS")

proc rainbow() =
  # Concentric circles, with paper covering the lower half.
  for i, color in [colors[3], Coral, Gold, colors[6], colors[7], colors[2], paper]:
    disc(400, 326, 202-i*23, color)
  box(0, 326, Width, 124, paper)
  for x in [266, 534]:
    for dx in [-52, 48, 0]:
      disc(x+dx, 324, if dx == 0: 52 else: 35, White)
  for (x, y) in [(118, 225), (610, 148), (693, 270), (209, 137)]:
    box(x-3, y-15, 6, 30, Gold)
    box(x-12, y-3, 24, 6, Gold)

start("Paint")
box(0, 0, Width, Height, paper)
rainbow()
tools()
present()

var held, lastX, lastY: int
while running():
  var dirty = false
  for e in events():
    if e.key == 'c' or (e.kind == press and e.inside(684, 12, 96, 40)):
      box(0, Top, Width, Bottom-Top, paper)
      dirty = true
    elif e.key == 'e':
      ink = colors.high
      dirty = true
    elif e.kind == press and e.y < Top:
      for i in 0..<colors.len:
        if e.inside(166+i*42, 12, 40, 40): ink = i
      for i in 0..<sizes.len:
        if e.inside(550+i*38, 12, 36, 40): size = i
      dirty = true
    elif e.kind == release and e.button == held:
      held = 0
    elif e.kind in {press, motion}:
      if e.kind == press and e.button in [1, 3] and e.y < Bottom:
        held = e.button
        lastX = e.x
        lastY = e.y
      if held != 0:
        # Interpolate so even quick strokes leave no gaps.
        let dx = e.x-lastX
        let dy = e.y-lastY
        let steps = 1 + max(abs(dx), abs(dy)) div sizes[size]
        for i in 0..steps:
          disc(lastX + dx*i div steps, lastY + dy*i div steps,
               sizes[size], if held == 3: paper else: colors[ink])
        lastX = e.x
        lastY = e.y
        dirty = true
  if dirty:
    tools()
    present()
finish()
echo "Paint closed"
`,
};

export const balls = {
  id: 'linux-balls',
  title: 'Linux · Bouncing Balls',
  description:
    'Click to drop another ball. Press **Space** to pause or resume. Each step adds gravity, then mirrors the distance a ball travels past a wall.',
  expected: 'Bouncing balls closed',
  task: 'Change the gravity in `step` from `0.35` to `0.0` and compare the paths.',
  source: String.raw`import studio

type Ball = object
  x, y, vx, vy: float
  radius: int
  color: Color

const colors = [Coral, Mint, Gold, Lilac, 0x5C9BFF'u32, 0xFF81C2'u32]
var balls: seq[Ball]
var paused = false

proc addBall(x, y: int) =
  if balls.len == 24: return
  let i = balls.len
  let r = 15 + i*7 mod 14
  let speed = 3 + i mod 5
  balls.add Ball(x: float(clamp(x, r, Width-1-r)),
    y: float(clamp(y, Top+r, Bottom-1-r)), radius: r,
    vx: float(if i mod 2 == 0: speed else: -speed),
    vy: float(i mod 4 - 3), color: colors[i mod colors.len])

proc reset() =
  balls.setLen(0)
  for i, y in [170, 326, 115, 230, 155, 282]:
    addBall(80 + i*128, y)

proc bounce(pos, speed: var float; low, high: int) =
  pos += speed
  # Mirror the overshoot, not just the direction of travel.
  if pos < low.float:
    pos = 2*low.float - pos
    speed = -speed
  elif pos > high.float:
    pos = 2*high.float - pos
    speed = -speed

proc step() =
  for b in balls.mitems:
    b.vy += 0.35 # gravity
    bounce(b.x, b.vx, b.radius, Width-1-b.radius)
    bounce(b.y, b.vy, Top+b.radius, Bottom-1-b.radius)

proc draw() =
  box(0, Top, Width, Bottom-Top, Panel)
  for y in countup(Top+13, Bottom-1, 32):
    for x in countup(16, Width-1, 32): box(x, y, 3, 3, 0x374360)
  for b in balls:
    let (x, y, r) = (int(b.x), int(b.y), b.radius)
    for i in 1..3:
      let tx = x - int(b.vx*float(2*i+4))
      let ty = y - int(b.vy*float(2*i+4))
      disc(tx, ty, 7-i*2, b.color)
    disc(x, y, r, b.color)
    disc(x-r div 3, y-r div 3, r div 5, White)
  header("BOUNCING BALLS", Gold)
  text(379, 25, $balls.len & " / 24", Muted)
  button(548, 12, 108, 40, if paused: "PLAY" else: "PAUSE", Gold, Night)
  button(668, 12, 108, 40, "RESET")
  footer("CLICK TO DROP A BALL    SPACE PAUSES    R RESETS")
  present()

start("Bouncing balls")
reset()
draw()
var last = elapsed()
while running():
  var dirty = false
  for e in events():
    if e.kind notin {press, keyDown}: continue
    if e.key == ' ' or e.inside(548, 12, 108, 40): paused = not paused
    elif e.key == 'r' or e.inside(668, 12, 108, 40): reset()
    elif e.y in Top..<Bottom: addBall(e.x, e.y)
    dirty = true
  # Fixed time steps keep gravity independent of rendering speed.
  let now = elapsed()
  if paused: last = now
  while now - last >= 30:
    step()
    last += 30
    dirty = true
  if dirty: draw()
finish()
echo "Bouncing balls closed"
`,
};

export const life = {
  id: 'linux-life',
  title: 'Linux · Game of Life',
  description:
    'Cells with three neighbors are born. Living cells also survive with two. Click a cell to pause and toggle it. Use **Step** to advance one generation.',
  expected: 'Game of Life closed',
  task: 'Draw a line of three cells in an empty corner. Step twice. Why does `step` use a second grid?',
  source: String.raw`import studio

const
  cols = 48
  rows = 21
  size = 16

type Grid = array[rows, array[cols, bool]]
var cells: Grid
var generation: int
var paused = false

proc reset() =
  cells = default(Grid)
  generation = 0
  # A pulsar in the middle, gliders and blinkers on either side.
  for dx in [-1, 1]:
    for dy in [-1, 1]:
      for a in [1, 6]:
        for b in 2..4:
          cells[10+dy*a][24+dx*b] = true
          cells[10+dy*b][24+dx*a] = true
  for x in [3, 35]:
    for (dx, dy) in [(1, 0), (2, 1), (0, 2), (1, 2), (2, 2)]:
      cells[3+dy][x+dx] = true
    for y in 13..15: cells[y][x+6] = true

proc step() =
  var next: Grid
  for y in 0..<rows:
    for x in 0..<cols:
      var neighbors = 0
      for dy in -1..1:
        for dx in -1..1:
          if dx == 0 and dy == 0: continue
          # Wrap around both edges of the board.
          if cells[(y+dy+rows) mod rows][(x+dx+cols) mod cols]: inc neighbors
      next[y][x] = neighbors == 3 or (neighbors == 2 and cells[y][x])
  cells = next
  inc generation

proc draw() =
  box(0, 0, Width, Height, Night)
  header("GAME OF LIFE", Mint)
  text(306, 25, "GEN " & $generation, Muted)
  button(440, 12, 108, 40, if paused: "PLAY" else: "PAUSE", Mint, Night)
  button(560, 12, 96, 40, "STEP")
  button(668, 12, 108, 40, "RESET")
  for y in 0..<rows:
    for x in 0..<cols:
      let color = if cells[y][x]: Mint else: Panel
      box(17+x*size, 70+y*size, size-2, size-2, color)
  footer("CLICK A CELL TO EDIT    SPACE PAUSES    S STEPS")
  present()

start("Game of Life")
reset()
draw()
var last = elapsed()
while running():
  var dirty = false
  for e in events():
    if e.kind notin {press, keyDown}: continue
    if e.key == ' ' or e.inside(440, 12, 108, 40):
      paused = not paused
    elif e.key == 's' or e.inside(560, 12, 96, 40):
      paused = true
      step()
    elif e.key == 'r' or e.inside(668, 12, 108, 40):
      paused = true
      reset()
    elif e.inside(16, 69, cols*size, rows*size):
      paused = true
      let (x, y) = ((e.x-16) div size, (e.y-69) div size)
      cells[y][x] = not cells[y][x]
    dirty = true
  if not paused and elapsed()-last >= 240:
    step()
    dirty = true
  if dirty:
    draw()
    last = elapsed()
finish()
echo "Game of Life closed"
`,
};

export const calculator = {
  id: 'linux-calculator',
  title: 'Linux · Calculator',
  description:
    'Click **7**, `*`, **6**, then **=**. The keypad and the keyboard share one `input` procedure. The display holds nine digits and `div` truncates toward zero.',
  expected: 'Display: 42',
  task: 'Try dividing by zero, then press `C` to clear the error.',
  source: String.raw`import studio

const
  keys = "789/456*123-C0=+"
  limit = 999_999_999

var value, left: int
var op: char
var entering: bool
var history, error: string

proc clear() =
  value = 0
  op = '\0'
  entering = false
  history = ""
  error = ""

proc input(key: char) =
  if key == 'C':
    clear()
  elif key in '0'..'9':
    if not entering:
      if op == '\0': clear()
      value = 0
      entering = true
    if value <= limit div 10:
      value = value*10 + ord(key) - ord('0')
  elif key in "+-*/=" and error.len == 0:
    if op != '\0' and entering:
      history = $left & " " & op & " " & $value & " ="
      case op
      of '+': value = left + value
      of '-': value = left - value
      of '*': value = left * value
      of '/':
        if value == 0: error = "DIVIDE BY 0"
        else: value = left div value
      else: discard
      if abs(value) > limit: error = "OUT OF RANGE"
      op = '\0'
    if key != '=' and error.len == 0:
      left = value
      op = key
      history = $left & " " & op
    entering = false

proc position(i: int): tuple[x, y: int] =
  (404 + i mod 4 * 96, 74 + i div 4 * 84)

proc draw() =
  box(0, 0, Width, Height, Night)
  header("CALCULATOR", Lilac)
  button(24, 74, 354, 324, "")
  text(46, 104, "INTEGER / 9 DIGITS", Lilac)
  text(46, 180, history, Muted)
  if error.len != 0:
    text(46, 230, error, Coral, 4)
  else:
    let digits = $value
    text(356 - digits.len*30, 230, digits, White, 5)
  box(46, 306, 310, 2, Muted)
  text(46, 340, "DIVISION TRUNCATES", Muted)
  for i, key in keys:
    let fill = case key
      of 'C': Coral
      of '=': Mint
      of '+', '-', '*', '/': Lilac
      else: Panel
    let (x, y) = position(i)
    button(x, y, 84, 72,
           $key, fill, if fill == Panel: White else: Night, 4)
  footer("CLICK THE KEYS    TRY 7 * 6 =    C CLEARS")
  present()

start("Calculator")
draw()
while running():
  var dirty = false
  for e in events():
    var key: char
    if e.kind == press:
      for i, label in keys:
        let (x, y) = position(i)
        if e.inside(x, y, 84, 72): key = label
    elif e.kind == keyDown:
      key = case e.key
        of 'c': 'C'
        of '\r': '='
        of '=': (if e.shift: '+' else: '=')
        of '8': (if e.shift: '*' else: '8')
        else: e.key
    if key in keys:
      input(key)
      dirty = true
  if dirty: draw()
finish()
echo "Display: ", (if error.len == 0: $value else: error)
`,
};

export const mandelbrot = {
  id: 'linux-mandelbrot',
  title: 'Linux · Mandelbrot',
  description:
    'Click the edge of the fractal to zoom in. Right-click or press **Reset** to start over. Two threads draw alternating pairs of rows on **2 CPUs** on isolated pages or share **1 CPU** elsewhere.',
  expected: 'Mandelbrot closed',
  task: 'Raise the iteration limit in `shade` from `48` to `80` and compare the edge detail.',
  source: String.raw`import studio, std/cpuinfo

const palette = [
  0x182444'u32, 0x1B2A56'u32, 0x27397C'u32, 0x4552A9'u32,
  0x6465DA'u32, 0x997BED'u32, 0xD088D8'u32, 0xFF93A0'u32,
  0xFFA665'u32, Gold, 0xFFE9AC'u32, White, 0xB0FCEA'u32, Mint,
  0x27B5BE'u32, 0x347DAB'u32, 0x205081'u32, 0x1D325A'u32]

proc shade(cx, cy: float): Color =
  var (x, y) = (0.0, 0.0)
  for i in 0..<48:
    if x*x + y*y > 4: return palette[i mod palette.len]
    let next = x*x - y*y + cx
    y = 2*x*y + cy
    x = next
  return Night

type
  View = object
    cx, cy: float
    zoom: int
  Job = tuple[view: View, first: int]

const
  midX = Width div 2
  midY = (Top+Bottom) div 2
  initial = View(cx: -0.65, cy: 0.0, zoom: 1)
var view = initial
let cpus = countProcessors()

proc scale(v: View): float = 160.0 * v.zoom.float

proc stripe(job: Job) {.thread.} =
  let scale = job.view.scale
  # Each thread owns alternate pairs of rows. A 2x2 pixel tile is one sample.
  for y in countup(job.first, Bottom-1, 4):
    let cy = job.view.cy + float(y-midY)/scale
    for x in countup(0, Width-1, 2):
      let cx = job.view.cx + float(x-midX)/scale
      let color = shade(cx, cy)
      for dy in 0..1:
        pixels[y+dy][x] = color
        pixels[y+dy][x+1] = color

proc draw() =
  var other: Thread[Job]
  createThread(other, stripe, (view, Top+2))
  stripe((view, Top))
  joinThread(other) # only the main thread touches SDL, after both stripes
  header("MANDELBROT", Coral)
  text(306, 25, "2 THREADS / " & $cpus & " CPU", Muted)
  text(550, 25, $view.zoom & "X", Mint)
  button(668, 12, 108, 40, "RESET")
  footer("CLICK TO ZOOM IN    RIGHT CLICK OR R TO RESET")
  present()

start("Mandelbrot")
draw()
while running():
  var dirty = false
  for e in events():
    if e.key == 'r' or (e.kind == press and (e.button == 3 or e.inside(668, 12, 108, 40))):
      view = initial
      dirty = true
    elif e.kind == press and e.y in Top..<Bottom and view.zoom < 256:
      view.cx += float(e.x-midX)/view.scale
      view.cy += float(e.y-midY)/view.scale
      view.zoom *= 2
      dirty = true
  if dirty: draw()
finish()
echo "Mandelbrot closed"
`,
};
