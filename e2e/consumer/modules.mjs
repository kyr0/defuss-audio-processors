// The package's processors, found through its own package.json exports, so the e2e exercises every module without a
// list to edit. `load` is the caller's own `(specifier) => import(specifier)`, so bare specifiers resolve in the
// caller's context: node_modules in Node, the import map in the browser.
// VERIFIED: make e2e (2026-12-04) found all seven exported processors through it in Node and in Chromium.
export async function processors(pkg, load) {
  const found = [];
  for (const key of Object.keys(pkg.exports)) {
    // the views (./ui/*) are not processors and need their peers (defuss), which ui.mjs exercises
    if (key === '.' || key === './worklet' || key.startsWith('./ui/')) continue;
    for (const value of Object.values(await load(`defuss-audio-processors/${key.slice(2)}`)))
      if (value && value.spec && typeof value.render === 'function' && !found.includes(value)) found.push(value);
  }
  return found.sort((a, b) => a.spec.name.localeCompare(b.spec.name));
}

/** The Wasm modules among `all`: an instrument of another package (the package's src/instrument.ts) has no `wasm`, runs
 * in that package's engine and gets checks of its own. */
export const wasmModules = (all) => all.filter((p) => p.spec.wasm);
export const instrumentsOf = (all) => all.filter((p) => !p.spec.wasm);

/** A sung phrase for the sung-note accumulator: the MIDI notes in `notes`, 0.4 s each with 0.1 s of silence between
 * them, as harmonic tones (eight harmonics at 1/h) at `sampleRate`, with a 10 ms fade at each end of a note. */
export function sungPhrase(notes, sampleRate) {
  const note = Math.round(0.4 * sampleRate), gap = Math.round(0.1 * sampleRate), fade = Math.round(0.01 * sampleRate);
  const out = new Float32Array(notes.length * (note + gap) + gap);
  notes.forEach((midi, k) => {
    const f = 440 * 2 ** ((midi - 69) / 12), at = gap + k * (note + gap);
    for (let i = 0; i < note; i++) {
      let v = 0;
      for (let h = 1; h <= 8; h++) v += Math.sin((2 * Math.PI * f * h * i) / sampleRate) / h;
      out[at + i] = 0.2 * v * Math.min(1, i / fade, (note - 1 - i) / fade);
    }
  });
  return out;
}

/** A click track for the tempo detector: a 60 Hz thump (40 ms decay) and a 2 kHz tick (5 ms decay) every 60 / bpm s
 * from `first` s, `seconds` long at `sampleRate`. */
export function clickTrack(bpm, first, seconds, sampleRate) {
  const out = new Float32Array(Math.round(seconds * sampleRate)), length = Math.round(0.12 * sampleRate);
  for (let t0 = first; t0 < seconds; t0 += 60 / bpm) {
    const a = Math.round(t0 * sampleRate);
    for (let i = 0; i < length && a + i < out.length; i++) {
      const t = i / sampleRate;
      out[a + i] += 0.6 * Math.sin(2 * Math.PI * 60 * t) * Math.exp(-t / 0.04) + 0.2 * Math.sin(2 * Math.PI * 2000 * t) * Math.exp(-t / 0.005);
    }
  }
  return out;
}

/** A parameter event for modules without a chosen one: the last parameter moves to the middle of its range; null for a
 * module without parameters. */
export function defaultEvent(spec) {
  const p = spec.params[spec.params.length - 1];
  if (!p) return null;
  return { param: p.name, value: p.values ? Math.min(1, p.max) : (p.min + p.max) / 2 };
}
