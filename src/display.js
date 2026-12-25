import { protocol } from '../web/src/workers/protocol.ts';
// Keep the compositor and untrusted guest pixels in the disposable worker.
// The only host inputs are events explicitly targeted at this pane's canvas.
import { createHeadless } from 'wland/headless';

export async function start(vm, wasm) {
  const width = 800,
    height = 450;
  const listener = vm.vsock.listen(1023);
  async function shell(command) {
    const r = await vm.exec('sh', ['-c', command]);
    if (r.exitCode !== 0) throw Error(r.stderr || 'Could not start the Linux display.');
  }
  await shell(`mkdir -p /run/user/0 /tmp/.X11-unix /var/lib/xkb /tmp/.ICE-unix /var/log
    chmod 700 /run/user/0; chmod 1777 /tmp/.X11-unix
    XDG_RUNTIME_DIR=/run/user/0 setsid wlandr --link vsock:2:1023 --buffers kwshm --display wayland-0 </dev/null >/tmp/way.log 2>&1 &`);
  let dirty = false;
  const desktop = await createHeadless({
    wasm,
    width,
    height,
    link: await listener.accept(),
    shortcuts: false,
    buffers: {
      open: (h) => vm.shm.openId(h.id),
      read: async (file, offset, dst) => dst.set(await file.read(offset, dst.length)),
      close: (file) => file.close(),
    },
    onWindowsChange() {
      // wland cascades windows, but the Xwayland desktop already fills
      // the output. An offset would crop its right and bottom edges.
      for (const win of desktop.windows()) {
        if (win.width === width && win.height === height && (win.x || win.y)) desktop.move(win, 0, 0);
      }
    },
    onEvent(event) {
      if (event.type === 'commit') dirty = true;
    },
  });
  const timer = setInterval(() => {
    if (!dirty) return;
    dirty = false;
    const frame = desktop.screenshot();
    postMessage({ version: protocol, type: 'frame', frame }, [frame.data.buffer]);
  }, 33);
  self.onmessage = ({ data }) => {
    if (data?.version !== protocol || data.type !== 'input') return;
    const { key, down, x, y, button } = data;
    if (key) {
      try {
        down ? desktop.keyDown(key) : desktop.keyUp(key);
      } catch {
        /* No evdev equivalent. */
      }
    } else {
      desktop.pointerMove(x, y);
      if (button) down ? desktop.pointerDown(button) : desktop.pointerUp(button);
    }
  };
  await shell(`XDG_RUNTIME_DIR=/run/user/0 WAYLAND_DISPLAY=wayland-0 setsid Xwayland :0 -nolisten tcp -shm -extension GLX -geometry ${width}x${height} -noreset </dev/null >/tmp/xlog 2>&1 &
    for i in $(seq 100); do [ -S /tmp/.X11-unix/X0 ] && exit 0; sleep 0.05; done
    cat /tmp/xlog >&2; exit 1`);
  postMessage({ version: protocol, type: 'stage', stage: 'Running' });
  return {
    env: {
      NIMPLAY_DISPLAY: '1',
      DISPLAY: ':0',
      XDG_RUNTIME_DIR: '/run/user/0',
      WAYLAND_DISPLAY: 'wayland-0',
      SDL_VIDEODRIVER: 'x11',
      SDL_VIDEO_DRIVER: 'x11',
      SDL_RENDER_DRIVER: 'software',
      SDL_FRAMEBUFFER_ACCELERATION: '0',
    },
    dispose() {
      clearInterval(timer);
      self.onmessage = null;
      desktop.dispose();
    },
  };
}
