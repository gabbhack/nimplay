// A small common command line, not arbitrary arguments to the WASM tools.
// Resolve presets before dispatch so both engines see the same overrides.
export function parseFlags(text) {
  if (text.length > 512) throw Error('Compiler flags must fit in 512 characters.');
  const defines = [];
  let opt = 'none', checks, bounds = true; // Leave Nim's check defaults alone unless specified.
  for (const flag of text.split(/\s+/)) {
    if (!flag) continue;
    const define = flag.match(/^(?:-d|--define)[:=]([a-z]\w*(?:\.\w+)*)(?:[:=]([\w.+-]+))?$/i);
    if (define) {
      let [, name, value] = define;
      if (/^(release|danger)$/i.test(name)) {
        if (value) throw Error(`Use -d:${name} without a value.`);
        name = name.toLowerCase();
        opt = 'speed';
        if (name === 'danger') { checks = false; bounds = false; }
      }
      defines.push(value ? `${name}=${value}` : name);
      continue;
    }
    const optimization = flag.match(/^--opt[:=](none|speed|size)$/i);
    if (optimization) { opt = optimization[1].toLowerCase(); continue; }
    const check = flag.match(/^--(checks|boundChecks)[:=](on|off)$/i);
    if (!check) throw Error(`Unsupported compiler flag: ${flag}`);
    bounds = check[2].toLowerCase() === 'on';
    if (check[1].toLowerCase() === 'checks') checks = bounds;
  }
  return { defines, opt, checks, bounds };
}
