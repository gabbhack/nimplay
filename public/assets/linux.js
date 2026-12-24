// A runtime belongs to the pane, not to the shared compiler installation.
import { jspi, smp } from './compilers.js?v=13';

export function initRuntime(pane, changed) {
  const { el } = pane;
  const runtime = el.querySelector('.runtime');
  const options = el.querySelector('.linux-options');
  const mode = options.querySelector('select');
  const [display, audio] = options.querySelectorAll('input');
  const help = options.querySelector('small');
  const canvas = el.querySelector('canvas');

  function refresh() {
    const { compiler, linux } = pane;
    canvas.hidden = true;
    runtime.hidden = pane.format !== 'run' || !(compiler.supportsLinux || linux);
    runtime.value = linux ? 'linux' : 'wasi';
    runtime.options[1].disabled = !jspi || !compiler.supportsLinux;
    runtime.title = !jspi ? 'Linux requires WebAssembly JSPI' : 'Execution environment';
    options.hidden = runtime.hidden || !linux;
    if (options.hidden) {
      if (!linux) mode.value = 'single';
      return;
    }
    mode.value = linux.mode;
    mode.options[1].disabled = !compiler.threads;
    mode.options[2].disabled = !compiler.threads || !smp;
    display.checked = linux.display;
    audio.checked = linux.audio;
    help.textContent = !compiler.supportsLinux || !jspi ? 'Linux unavailable. Choose WASI or update the compiler and browser.' :
      !compiler.threads ? 'Threads require Nim 2.4+.' : !smp ? '2 CPUs require COOP/COEP.' : '';
  }
  runtime.onchange = options.onchange = () => {
    pane.linux = runtime.value === 'linux' ? { mode: mode.value, display: display.checked, audio: audio.checked } : undefined;
    refresh();
    changed();
  };
  return refresh;
}

// Create Web Audio only for an explicitly enabled run, in the click task
// (before async downloads). No guest access to the page, clipboard or mic.
export function devices(el, linux) {
  const canvas = el.querySelector('canvas');
  canvas.hidden = true;
  if (!linux?.display && !linux?.audio) return;
  const events = new AbortController();
  const audio = linux.audio ? new AudioContext() : null;
  let next = 0;
  return {
    connect(worker) {
      if (!linux.display) return;
      const listen = (type, fn) => canvas.addEventListener(type, fn, { signal: events.signal });
      const pressed = new Set();
      for (const type of ['keydown', 'keyup']) {
        listen(type, event => {
          if (event.code === 'Tab') return;
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          const down = type === 'keydown';
          if (down) pressed.add(event.code);
          else pressed.delete(event.code);
          worker.postMessage({ key: event.code, down });
        });
      }
      // A mouse chord has just one pointerdown and one pointerup. The
      // intermediate presses and releases are reported on pointermove.
      const buttons = [[1, 'left'], [2, 'right'], [4, 'middle']];
      let pointer = null, held = 0, x, y;
      function setButtons(next) {
        for (const [mask, button] of buttons) {
          if ((held ^ next) & mask) worker.postMessage({ x, y, button, down: !!(next & mask) });
        }
        held = next;
      }
      function releasePointer() {
        pointer = null;
        setButtons(0);
      }
      function blur() {
        releasePointer();
        for (const key of pressed) worker.postMessage({ key, down: false });
        pressed.clear();
      }
      listen('blur', blur);
      window.addEventListener('blur', blur, { signal: events.signal });
      listen('contextmenu', event => event.preventDefault());
      for (const type of ['pointercancel', 'lostpointercapture']) {
        listen(type, event => { if (event.pointerId === pointer) releasePointer(); });
      }
      for (const type of ['pointermove', 'pointerdown', 'pointerup']) {
        listen(type, event => {
          if (pointer !== null && event.pointerId !== pointer) return;
          if (type === 'pointerdown') {
            canvas.focus();
            pointer = event.pointerId;
            canvas.setPointerCapture(pointer);
          }
          const rect = canvas.getBoundingClientRect();
          x = (event.clientX - rect.left) * canvas.width / rect.width;
          y = (event.clientY - rect.top) * canvas.height / rect.height;
          // Ignore drags begun elsewhere or already cancelled. The worker
          // moves to (x, y) before applying each button change.
          const next = event.pointerId === pointer ? event.buttons & 7 : 0;
          if (held === next) worker.postMessage({ x, y });
          else setButtons(next);
          if (type === 'pointerup') pointer = null;
        });
      }
    },
    paint({ width, height, data }) {
      if (canvas.hidden) {
        canvas.width = width;
        canvas.height = height;
        canvas.hidden = false;
      }
      const pixels = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
      canvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
    },
    play({ data, frames, format: { rate, channels, frameBytes } }) {
      // Bound the queue if playback is blocked or the tab is backgrounded.
      if (!frames || next > audio.currentTime + 0.5) return;
      const buffer = audio.createBuffer(channels, frames, rate);
      const wide = frameBytes === channels * 2;
      const samples = wide ? new Int16Array(data.buffer, data.byteOffset, frames * channels) : data;
      for (let channel = 0; channel < channels; channel++) {
        const out = buffer.getChannelData(channel);
        for (let i = 0; i < frames; i++) {
          const sample = samples[i * channels + channel];
          out[i] = wide ? sample / 32768 : (sample - 128) / 128;
        }
      }
      const node = audio.createBufferSource();
      node.buffer = buffer;
      node.connect(audio.destination);
      next = Math.max(next, audio.currentTime);
      node.start(next);
      next += buffer.duration;
    },
    close(completed) {
      events.abort();
      if (!completed) canvas.hidden = true;
      if (!audio) return;
      const delay = completed ? Math.max(0, next - audio.currentTime) : 0;
      if (delay) setTimeout(() => audio.close(), delay * 1000);
      else audio.close();
    },
  };
}
