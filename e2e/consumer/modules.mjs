// The package's processors, found through its own package.json exports, so the e2e exercises every module without a
// list to edit. `load` is the caller's own `(specifier) => import(specifier)`, so bare specifiers resolve in the
// caller's context: node_modules in Node, the import map in the browser.
// VERIFIED: make e2e (2026-12-04) found all seven exported processors through it in Node and in Chromium.
export async function processors(pkg, load) {
  const found = [];
  for (const key of Object.keys(pkg.exports)) {
    if (key === '.' || key === './worklet') continue;
    for (const value of Object.values(await load(`defuss-audio-processors/${key.slice(2)}`)))
      if (value && value.spec && typeof value.render === 'function' && !found.includes(value)) found.push(value);
  }
  return found.sort((a, b) => a.spec.name.localeCompare(b.spec.name));
}

/** A parameter event for modules without a chosen one: the last parameter moves to the middle of its range; null for a
 * module without parameters. */
export function defaultEvent(spec) {
  const p = spec.params[spec.params.length - 1];
  if (!p) return null;
  return { param: p.name, value: p.values ? Math.min(1, p.max) : (p.min + p.max) / 2 };
}
