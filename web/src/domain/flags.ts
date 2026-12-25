// A small common command line, not arbitrary arguments to the WASM tools.
// Resolve presets before dispatch so both engines see the same overrides.
export function parseFlags(text: string) {
  if (text.length > 512) throw Error('Compiler flags must fit in 512 characters.');
  const defines: string[] = [];
  let opt = 'none',
    checks,
    bounds; // Preserve Nim's own defaults (e.g. -d:quick).
  for (const flag of text.split(/\s+/)) {
    if (!flag) continue;
    const define = flag.match(/^(?:-d|--define)[:=]([a-z]\w*(?:\.\w+)*)(?:[:=]([\w.+-]+))?$/i);
    if (define?.[1]) {
      let name = define[1];
      const value = define[2];
      // Nim's specialDefine uses cmpIgnoreStyle. Keep unrelated names intact.
      const normalized = name.replaceAll('_', '').toLowerCase();
      if (normalized === 'release' || normalized === 'danger') {
        if (value) throw Error(`Use -d:${normalized} without a value.`);
        name = normalized;
        opt = 'speed';
        if (name === 'danger') {
          checks = false;
          bounds = false;
        }
      }
      defines.push(value ? `${name}=${value}` : name);
      continue;
    }
    const optimization = flag.match(/^--opt[:=](none|speed|size)$/i);
    if (optimization?.[1]) {
      opt = optimization[1].toLowerCase();
      continue;
    }
    const check = flag.match(/^--(checks|boundChecks)[:=](on|off)$/i);
    if (!check) throw Error(`Unsupported compiler flag: ${flag}`);
    bounds = check[2]?.toLowerCase() === 'on';
    if (check[1]?.toLowerCase() === 'checks') checks = bounds;
  }
  return { defines, opt, checks, bounds };
}

// Keep the dialog and shared links in the same single-line form. Validate
// the original text first so extra whitespace still counts toward the limit.
export function normalizeFlags(text: string) {
  parseFlags(text);
  return text.trim().replace(/\s+/g, ' ');
}
