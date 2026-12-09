/** Four cards whose module is best heard inside a chain, so the card builds the chain around it:
 * - loudness_match: the input through a multiband compressor or saturator, then loudness_match with the dry input as its
 *   reference; an A/B picks dry, processed or processed and matched, so the processor is judged at equal loudness.
 * - legato_filter: a small synth plays a melody of held notes whose envelope restarts on each note-on the filter lets
 *   through; legato off restarts it on every note, legato on only on each phrase's first.
 * - distortion: Vital's distortion section, with the module in the middle: an optional filter before or after it, a DC
 *   filter, the dry/wet mix and an output level; each type has its own knob (site/distortion-modes.ts). Live, the dry
 *   path is delayed by the frames the ring chain holds, read from the bridges' counters, so dry and wet line up; a fixed
 *   delay would guess the chain's latency. VERIFIED: a probe in Chromium (2026-12-05) read a steady 384-frame difference
 *   between a ring chain's input and output counters, with no frame lost.
 * - upsampler: Vital's oversampling, the job the module has there. It interpolates F samples from each low-rate
 *   sample; alone at one rate it reads every F-th input sample without an anti-aliasing filter, which aliases. Render
 *   compares a distortion at 48 kHz with the same distortion between the upsampler and the decimator at F x 48 kHz.
 *   Live runs at one rate, so it plays the decimator then the upsampler: the input band-limited, then interpolated.
 * VERIFIED: e2e/docs.ts checks that the matched render's integrated loudness is within 1 LU of the dry input's, that
 * legato on lets fewer note-ons through than legato off, that every distortion type renders, and that the upsampler card
 * renders the plain and oversampled distortion. */
import { audioRings, graphInput, graphOutput, type Bridge, type ParamEvent, type Processor } from 'defuss-audio-processors';
import { encodeWav, meter, playing, RATE, RingReader, source, type Graph, type Input, type Session } from './audio.ts';
import { amountOf, describeMode, driveFor } from './distortion-modes.ts';
import { spectrum, waveform } from 'defuss-audio-processors/ui/draw';
import { integrated, routeLive, routeOffline } from './routing.ts';

type Parts = Omit<Session, 'card' | 'mode' | 'graph'>;

/** What a demo needs from its card. */
export interface DemoHost {
  el: HTMLElement;
  canvas: HTMLCanvasElement;
  screenLabel: HTMLElement;
  result: HTMLElement;
  processor: Processor;
  params(): Record<string, number>;
  input(): Input;
  channels(g: Graph): Promise<Float32Array[]>;
  say(text: string, error?: boolean): void;
  /** Starts the card's session again with the current settings. */
  restart(): void;
  offer(channels: readonly Float32Array[], rate: number, encode: typeof encodeWav): void;
  /** Where the card sends knob changes while the demo runs live (null when it ends). */
  control: ((name: string, value: number) => void) | null;
}

const loaded = new Map<string, Promise<Processor>>();
/** A processor of the package by its export path, imported once. */
export function processorAt(path: string): Promise<Processor> {
  let p = loaded.get(path);
  if (!p) {
    const specifier = `defuss-audio-processors/${path}`;
    p = import(/* @vite-ignore */ specifier).then((m: Record<string, unknown>) => {
      const found = Object.values(m).find((v) => (v as Processor)?.spec && typeof (v as Processor).render === 'function');
      if (!found) throw new Error(`${path}: no processor`);
      return found as Processor;
    });
    loaded.set(path, p);
  }
  return p;
}

// --- loudness_match ---------------------------------------------------------------------------------------------

/** The processors the chain offers, with the settings that make them audibly louder or denser. */
const CHAIN: Record<string, { name: string; params: Record<string, number> }> = {
  'effects/multiband_compressor': { name: 'multiband_compressor', params: {} },
  'effects/adaa_saturate': { name: 'saturator', params: { drive: 12 } },
  'effects/distortion': { name: 'distortion', params: { drive: 12 } },
};
const chainOf = (host: DemoHost) => host.el.querySelector<HTMLSelectElement>('[data-chain]')?.value ?? 'effects/multiband_compressor';
const heard = (host: DemoHost) => host.el.querySelector('[data-ab] [aria-pressed="true"]')?.getAttribute('value') ?? 'matched';
const PATHS = ['dry', 'processed', 'matched'] as const;

/** Three gains into the master, one per path; `pick` opens the one the A/B names. */
function abGains(g: Graph, host: DemoHost): { gains: Record<(typeof PATHS)[number], GainNode>; pick(): void } {
  const gains = Object.fromEntries(PATHS.map((p) => [p, new GainNode(g.context, { gain: 0 })])) as Record<(typeof PATHS)[number], GainNode>;
  for (const gn of Object.values(gains)) gn.connect(g.master);
  const pick = () => { const h = heard(host); for (const p of PATHS) gains[p].gain.setTargetAtTime(p === h ? 1 : 0, g.context.currentTime, 0.01); };
  pick();
  return { gains, pick };
}

/** Wires the A/B buttons to `pick` for the demo's life. */
function abButtons(host: DemoHost, pick: () => void): () => void {
  const buttons = [...host.el.querySelectorAll<HTMLButtonElement>('[data-ab] .toggle')];
  // the click stops at the button: the toggle group's own handler would unpress the button just pressed (site/processor-card.ts)
  // VERIFIED: e2e/docs.ts clicks loudness_match's A/B and requires the clicked button pressed
  const on = (b: HTMLButtonElement) => (e: Event) => {
    e.stopPropagation();
    for (const o of buttons) { o.setAttribute('aria-pressed', String(o === b)); o.setAttribute('tabindex', o === b ? '0' : '-1'); }
    pick();
  };
  const handlers = buttons.map((b) => [b, on(b)] as const);
  for (const [b, h] of handlers) b.addEventListener('click', h);
  return () => { for (const [b, h] of handlers) b.removeEventListener('click', h); };
}

export async function liveMatch(host: DemoHost, g: Graph): Promise<Parts> {
  const ctx = g.context, path = chainOf(host), chain = await processorAt(path), { params } = CHAIN[path]!;
  const dry = await source(g, host.input());
  // Three ring pairs from the same source: one per chain instance and the dry reference; a ring has one reader. The
  // bridges into them start last, once everything that drains them runs (see routeLive in site/routing.ts).
  const [toMatched, toHeard, reference] = [0, 1, 2].map(() => audioRings(2, 16384));
  const processed = await chain.live(ctx, { channels: 2, input: toMatched!, params, frames: 16384 });
  const shown = await chain.live(ctx, { channels: 2, input: toHeard!, params, frames: 16384 });
  const match = await host.processor.live(ctx, { params: host.params(), input: [...reference!, ...processed.output], frames: 16384 });
  for (const l of [processed, shown, match]) meter(g, l);
  const { gains, pick } = abGains(g, host);
  dry.node.connect(gains.dry);
  (await graphOutput(ctx, { rings: shown.output })).node.connect(gains.processed);
  (await graphOutput(ctx, { rings: match.output })).node.connect(gains.matched);
  for (const b of await Promise.all([toMatched!, toHeard!, reference!].map((rings) => graphInput(ctx, { rings })))) dry.node.connect(b.node);
  host.control = (name, value) => void match.control.set(name, value);
  const unwire = abButtons(host, pick);
  host.screenLabel.textContent = `live · input → ${CHAIN[path]!.name} → loudness_match (reference: the dry input)`;
  host.say(`Live: switch Dry, Processed and Processed, matched; the match settles within its ${host.params().window} s window`);
  return { tick: () => spectrum(host.canvas, g.analyser), stop: () => { unwire(); host.control = null; dry.stop(); } };
}

export async function offlineMatch(host: DemoHost, g: Graph): Promise<Parts> {
  const path = chainOf(host), chain = await processorAt(path), { name, params } = CHAIN[path]!;
  const dry = (await host.channels(g)).slice(0, 2);
  const t0 = performance.now();
  const processed = await chain.render({ sampleRate: RATE, input: dry, params });
  const matched = await host.processor.render({ sampleRate: RATE, input: [...dry, ...processed], params: host.params() });
  const ms = performance.now() - t0;
  g.rendered = { ms, frames: dry[0]!.length };
  const [l0, l1, l2] = await Promise.all([dry, processed, matched].map(integrated));
  const { gains, pick } = abGains(g, host);
  const players = [dry, processed, matched].map((x, k) => {
    const p = playing(g, x, true, RATE, false);
    p.node.connect(gains[PATHS[k]!]);
    return p;
  });
  const unwire = abButtons(host, pick);
  const view = { dry, processed, matched };
  host.offer(matched, RATE, encodeWav);
  host.screenLabel.textContent = `offline · input → ${name} → loudness_match; the waveform of what you hear`;
  const lufs = (x: number) => `${x.toFixed(1)} LUFS`;
  host.result.hidden = false;
  host.result.textContent = `Integrated loudness: dry ${lufs(l0!)}, ${name} ${lufs(l1!)}, matched ${lufs(l2!)}. Matched is the ${name} at the dry input's loudness, so the A/B compares sound, not level.`;
  host.say(`Rendered ${name} and loudness_match in ${ms.toFixed(1)} ms`);
  return {
    tick: () => {
      const p = players[0]!, d = p.duration;
      waveform(host.canvas, view[heard(host) as keyof typeof view], ((g.context.currentTime - p.started) / d) % 1);
    },
    stop: () => { unwire(); for (const p of players) p.stop(); },
  };
}

// --- legato_filter ----------------------------------------------------------------------------------------------

/** Two phrases of four notes; within a phrase every note is held to the phrase's end, so the note-ons follow each
 * other without a note-off between them: the case the filter drops with legato on (a note-off between two note-ons
 * lets the second through). */
const PHRASES = [[60, 62, 64, 67], [65, 64, 62, 60]];
const STEP = 0.3, GAP = 0.6;
interface Note { midi: number; on: number; off: number }
function melody(): { notes: Note[]; length: number } {
  const notes: Note[] = [];
  let t = 0.05;
  for (const phrase of PHRASES) {
    phrase.forEach((midi, k) => notes.push({ midi, on: t + k * STEP, off: t + phrase.length * STEP - 0.05 }));
    t += phrase.length * STEP + GAP;
  }
  return { notes, length: t };
}
const hz = (m: number) => 440 * 2 ** ((m - 69) / 12);

/** The filter's input events for the melody, repeated over `seconds`: 2 = note-on, 5 = note-off. */
function triggers(seconds: number): { events: ParamEvent[]; notes: Note[] } {
  const { notes, length } = melody(), all: Note[] = [], events: ParamEvent[] = [];
  for (let base = 0; base + length <= seconds; base += length) for (const n of notes) all.push({ midi: n.midi, on: base + n.on, off: base + n.off });
  for (const n of all) {
    events.push({ frame: Math.round(n.on * RATE), param: 'trigger', value: 2 });
    events.push({ frame: Math.round(n.off * RATE), param: 'trigger', value: 5 });
  }
  return { events: events.sort((a, b) => a.frame - b.frame), notes: all };
}

/** The synth: a pitch that follows every note-on (with a 25 ms glide), an envelope that restarts on each note-on the
 * filter lets through and releases when no note is held; a soft sawtooth through a one-pole lowpass. */
function synth(notes: Note[], codes: Float32Array): Float32Array {
  const out = new Float32Array(codes.length), ons = new Map<number, number>(), offs = new Map<number, number>();
  for (const n of notes) { ons.set(Math.round(n.on * RATE), n.midi); offs.set(Math.round(n.off * RATE), (offs.get(Math.round(n.off * RATE)) ?? 0) + 1); }
  let held = 0, pitch = notes[0]?.midi ?? 60, target = pitch, env = 0, stage: 'idle' | 'attack' | 'decay' | 'release' = 'idle', phase = 0, lp = 0;
  const glide = 1 - Math.exp(-1 / (0.025 * RATE)), decay = 1 - Math.exp(-1 / (0.25 * RATE)), release = 1 - Math.exp(-1 / (0.12 * RATE));
  for (let i = 0; i < out.length; i++) {
    const on = ons.get(i);
    if (on !== undefined) { held++; target = on; }
    if (codes[i] === 2) stage = 'attack';
    held -= offs.get(i) ?? 0;
    if (held <= 0 && stage !== 'idle' && offs.has(i)) { held = 0; stage = 'release'; }
    if (stage === 'attack') { env += 1 / (0.006 * RATE); if (env >= 1) { env = 1; stage = 'decay'; } }
    else if (stage === 'decay') env += (0.55 - env) * decay;
    else if (stage === 'release') { env -= env * release; if (env < 1e-4) { env = 0; stage = 'idle'; } }
    pitch += (target - pitch) * glide;
    phase = (phase + hz(pitch) / RATE) % 1;
    lp += 0.18 * (2 * phase - 1 - lp);
    out[i] = 0.35 * env * lp;
  }
  return out;
}

export async function offlineLegato(host: DemoHost, g: Graph): Promise<Parts> {
  const seconds = 8, { events, notes } = triggers(seconds);
  const t0 = performance.now();
  const [codes] = await host.processor.render({ sampleRate: RATE, frames: Math.round(seconds * RATE), params: host.params(), events });
  const ms = performance.now() - t0;
  g.rendered = { ms, frames: codes!.length };
  let through = 0;
  for (const v of codes!) if (v === 2) through++;
  const tone = synth(notes, codes!);
  const p = playing(g, [tone, tone], true);
  host.offer([tone, tone], RATE, encodeWav);
  host.result.hidden = false;
  host.result.textContent = `${notes.length} note-ons in, ${through} out (legato ${host.params().legato ? 'on' : 'off'}). Each note-on that comes out restarts the synth's envelope; toggle legato to hear the overlapping notes tie.`;
  host.screenLabel.textContent = 'offline · the synth the filter drives; marks are the note-ons it lets through';
  host.say(`Rendered ${seconds} s in ${ms.toFixed(1)} ms`);
  const marks: number[] = [];
  for (let i = 0; i < codes!.length; i++) if (codes![i] === 2) marks.push(i / codes!.length);
  return { tick: () => waveform(host.canvas, [tone], ((g.context.currentTime - p.started) / p.duration) % 1, marks), stop: () => p.stop() };
}

export async function liveLegato(host: DemoHost, g: Graph): Promise<Parts> {
  const ctx = g.context, live = await host.processor.live(ctx, { params: host.params(), frames: 16384 });
  meter(g, live);
  host.control = (name, value) => void live.control.set(name, value);
  const osc = new OscillatorNode(ctx, { type: 'sawtooth' }), lowpass = new BiquadFilterNode(ctx, { frequency: 2200 }), amp = new GainNode(ctx, { gain: 0 });
  osc.connect(lowpass).connect(amp).connect(g.master);
  osc.start();
  const reader = new RingReader(live.output), { notes, length } = melody(), start = ctx.currentTime + 0.1;
  let next = 0, cycle = 0, held = 0;
  const queue: { at: number; on: boolean; midi: number }[] = [];
  const fill = () => {
    for (const n of notes) queue.push({ at: start + cycle * length + n.on, on: true, midi: n.midi }, { at: start + cycle * length + n.off, on: false, midi: n.midi });
    queue.sort((a, b) => a.at - b.at);
    cycle++;
  };
  fill();
  return {
    tick: () => {
      const now = ctx.currentTime;
      if (queue.length < notes.length) fill();
      // Send the melody's events as they fall due; the pitch follows every note-on.
      while (next < queue.length && queue[next]!.at <= now) {
        const e = queue[next++]!;
        live.control.set('trigger', e.on ? 2 : 5);
        if (e.on) { held++; osc.frequency.setTargetAtTime(hz(e.midi), now, 0.01); }
        else if (--held <= 0) { held = 0; amp.gain.cancelScheduledValues(now); amp.gain.setTargetAtTime(0, now, 0.04); }
      }
      queue.splice(0, next);
      next = 0;
      // Each note-on the filter lets through restarts the envelope.
      for (const v of reader.read()[0]!) if (v === 2) {
        amp.gain.cancelScheduledValues(now);
        amp.gain.setValueAtTime(0, now);
        amp.gain.linearRampToValueAtTime(0.3, now + 0.006);
        amp.gain.setTargetAtTime(0.17, now + 0.006, 0.08);
      }
      spectrum(host.canvas, g.analyser);
    },
    stop: () => { host.control = null; osc.stop(); },
  };
}

// --- distortion -------------------------------------------------------------------------------------------------

type Live = Awaited<ReturnType<Processor['live']>>;
const gainOf = (db: number) => 10 ** (db / 20);
const FILTER = ['cutoff', 'resonance', 'blend'] as const;
/** The filter's svf_filter parameters from the distortion card's knobs; its card's response view measures them too. */
export const filterParams = (p: Record<string, number>) => ({ cutoff: p.cutoff!, resonance: p.resonance!, blend: p.blend! });
/** The distortion module's own parameters from its card's knobs (one amount knob per type). */
export const moduleParams = (p: Record<string, number>) => ({ type: p.type!, drive: driveFor(p.type!, amountOf(p.type!, p)), oversampling: p.oversampling ?? 1 });

/** Shows the panel of the selected type; the card calls it once, the type select keeps it in step. */
export function bindModes(el: HTMLElement): void {
  const select = el.querySelector<HTMLSelectElement>('[data-param="type"]');
  const show = () => { for (const panel of el.querySelectorAll<HTMLElement>('[data-mode]')) panel.hidden = panel.dataset.mode !== select?.value; };
  select?.addEventListener('change', show);
  show();
}

export async function liveDistortion(host: DemoHost, g: Graph): Promise<Parts> {
  const ctx = g.context, p = host.params(), order = p.filterOrder ?? 0;
  const [module, svf, dc] = await Promise.all(['effects/distortion', 'filters/svf_filter', 'filters/dc_filter'].map(processorAt));
  const src = await source(g, host.input());
  // the bridge into the first ring starts last, once the stages and the route run (see routeLive in site/routing.ts)
  const intoRings = audioRings(2, 16384);
  let rings = intoRings, filter: Live | null = null, into: Bridge | null = null;
  const stage = async (proc: Processor, params: Record<string, number> = {}) => {
    const l = await proc.live(ctx, { channels: 2, input: rings, params, frames: 16384 });
    meter(g, l);
    rings = l.output;
    return l;
  };
  if (order === 1) filter = await stage(svf!, filterParams(p));
  const distortion = await stage(module!, moduleParams(p));
  await stage(dc!);
  if (order === 2) filter = await stage(svf!, filterParams(p));
  const out = await graphOutput(ctx, { rings });
  const wet = new GainNode(ctx, { gain: p.mix }), dry = new GainNode(ctx, { gain: 1 - p.mix! }), level = new GainNode(ctx, { gain: gainOf(p.output!) });
  const align = new DelayNode(ctx, { maxDelayTime: 1 });
  out.node.connect(wet).connect(level);
  src.node.connect(align).connect(dry).connect(level);
  const route = await routeLive(g, host.el, { dry: src.node, wet: level, held: () => (into?.frames ?? 0) - out.frames });
  into = await graphInput(ctx, { rings: intoRings });
  src.node.connect(into.node);
  const smooth = (param: AudioParam, v: number) => param.setTargetAtTime(v, ctx.currentTime, 0.01);
  host.control = (name, value) => {
    const q = host.params();
    if (name === 'filterOrder') return host.restart();
    if ((FILTER as readonly string[]).includes(name)) filter?.control.set(name, value);
    else if (name === 'mix') { smooth(wet.gain, value); smooth(dry.gain, 1 - value); }
    else if (name === 'output') smooth(level.gain, gainOf(value));
    else { const m = moduleParams(q); distortion.control.set('type', m.type); distortion.control.set('drive', m.drive); distortion.control.set('oversampling', m.oversampling); }
    host.result.textContent = describeMode(q.type!, q);
  };
  host.result.hidden = false;
  host.result.textContent = describeMode(p.type!, p);
  host.screenLabel.textContent = `live · ${order ? `svf_filter ${order === 1 ? 'before' : 'after'} ` : ''}distortion, dc_filter, dry/wet mix`;
  host.say('Live: turn the type\'s knob; the filter and the mix around the module make up the distortion section');
  return {
    delay: () => route.delay(),
    tick: () => {
      route.tick();
      // The ring chain delays the wet path by the frames it holds; the dry path waits as long.
      if (out.frames > 0) {
        const lag = (into.frames - out.frames) / ctx.sampleRate;
        if (Math.abs(lag - align.delayTime.value) > 32 / ctx.sampleRate) align.delayTime.setValueAtTime(Math.min(1, Math.max(0, lag)), ctx.currentTime);
      }
      spectrum(host.canvas, g.analyser);
    },
    stop: () => { route.stop(); host.control = null; src.stop(); },
  };
}

export async function offlineDistortion(host: DemoHost, g: Graph): Promise<Parts> {
  const p = host.params(), order = p.filterOrder ?? 0;
  const [module, svf, dc] = await Promise.all(['effects/distortion', 'filters/svf_filter', 'filters/dc_filter'].map(processorAt));
  const x = (await host.channels(g)).slice(0, 2);
  const t0 = performance.now();
  let y = x;
  if (order === 1) y = await svf!.render({ sampleRate: RATE, input: y, params: filterParams(p) });
  y = await module!.render({ sampleRate: RATE, input: y, params: moduleParams(p) });
  y = await dc!.render({ sampleRate: RATE, input: y });
  if (order === 2) y = await svf!.render({ sampleRate: RATE, input: y, params: filterParams(p) });
  const ms = performance.now() - t0, mix = p.mix!, gain = gainOf(p.output!);
  g.rendered = { ms, frames: x[0]!.length };
  const out = y.map((c, k) => c.map((v, i) => gain * (mix * v + (1 - mix) * x[k]![i]!)));
  const route = await routeOffline(g, host.el, { dry: x, variants: [out], changed: (h) => host.offer(h, RATE, encodeWav) });
  host.result.hidden = false;
  host.result.textContent = describeMode(p.type!, p);
  host.screenLabel.textContent = `offline · ${order ? `svf_filter ${order === 1 ? 'before' : 'after'} ` : ''}distortion, dc_filter, dry/wet mix`;
  host.say(`Rendered ${(x[0]!.length / RATE).toFixed(1)} s through ${order ? 3 : 2} modules in ${ms.toFixed(1)} ms`);
  return { tick: () => waveform(host.canvas, route.heard(), ((g.context.currentTime - route.started) / route.duration) % 1), stop: () => route.stop() };
}

// --- upsampler: oversampling ------------------------------------------------------------------------------------

/** The shapers the oversampling A/B offers: types of effects/distortion with drive in dB, loud in aliasing. */
const SHAPERS: Record<string, { type: number; drive: number; name: string }> = {
  hard: { type: 1, drive: 18, name: 'hard clip, +18 dB' },
  sine: { type: 3, drive: 18, name: 'sine fold, +18 dB' },
};
const shaperOf = (host: DemoHost) => SHAPERS[host.el.querySelector<HTMLSelectElement>('[data-shaper]')?.value ?? 'hard'] ?? SHAPERS.hard!;
const osHeard = (host: DemoHost) => host.el.querySelector('[data-ab] [aria-pressed="true"]')?.getAttribute('value') ?? 'oversampled';

export async function offlineOversampling(host: DemoHost, g: Graph): Promise<Parts> {
  const o = host.params().oversampling ?? 2, F = 2 ** o, shaper = shaperOf(host);
  const [up, module, down] = await Promise.all(['filters/upsampler', 'effects/distortion', 'filters/decimator'].map(processorAt));
  // the distortion at 1x on both sides (its own default is 2x): the comparison is the upsampler and decimator around it
  const x = (await host.channels(g)).slice(0, 2), n = x[0]!.length, params = { type: shaper.type, drive: shaper.drive, oversampling: 0 };
  const t0 = performance.now();
  const plain = await module!.render({ sampleRate: RATE, input: x, params });
  // Vital's oversampled chain at F x 48 kHz: each input sample at every F-th frame, the upsampler interpolates F frames
  // from it, the distortion runs on that stream, and the decimator's output is read on frame F m + F - 1, where the
  // m-th decimated sample's interpolation starts.
  const high = RATE * F, spread = x.map((c) => { const s = new Float32Array(n * F); for (let i = 0; i < n; i++) s[F * i] = c[i]!; return s; });
  const held = await up!.render({ sampleRate: high, input: spread, params: { oversampling: o } });
  const shaped = await module!.render({ sampleRate: high, input: held, params });
  const decimated = await down!.render({ sampleRate: high, input: shaped, params: { oversampling: o } });
  const oversampled = decimated.map((c) => Float32Array.from({ length: n }, (_, i) => c[F * i + F - 1] ?? 0));
  const ms = performance.now() - t0;
  g.rendered = { ms, frames: n };
  const route = await routeOffline(g, host.el, { dry: x, variants: [plain, oversampled], pick: () => (osHeard(host) === 'plain' ? 0 : 1), changed: (h) => host.offer(h, RATE, encodeWav) });
  const unwire = abButtons(host, () => route.apply());
  host.result.hidden = false;
  host.result.textContent = F === 1
    ? 'Oversampling 0 passes the input through: both sides are the plain distortion.'
    : `${shaper.name}: at 48 kHz its harmonics above 24 kHz fold back as aliasing; oversampled ×${F} (upsampler, distortion at ${high / 1000} kHz, decimator) they are filtered before the rate comes down. Switch to hear the difference.`;
  host.screenLabel.textContent = `offline · distortion at 48 kHz against upsampler → distortion → decimator at ×${F}`;
  host.say(`Rendered both in ${ms.toFixed(0)} ms`);
  return {
    tick: () => waveform(host.canvas, route.heard(), ((g.context.currentTime - route.started) / route.duration) % 1),
    stop: () => { unwire(); route.stop(); },
  };
}

export async function liveOversampling(host: DemoHost, g: Graph): Promise<Parts> {
  const ctx = g.context, o = host.params().oversampling ?? 2;
  const [down, up] = await Promise.all(['filters/decimator', 'filters/upsampler'].map(processorAt));
  const src = await source(g, host.input());
  // the bridge into the first ring starts last, once the stages and the route run (see routeLive in site/routing.ts)
  const intoRings = audioRings(2, 16384);
  let into: Bridge | null = null;
  const decimated = await down!.live(ctx, { channels: 2, input: intoRings, params: { oversampling: o }, frames: 16384 });
  const held = await up!.live(ctx, { channels: 2, input: decimated.output, params: { oversampling: o }, frames: 16384 });
  meter(g, decimated);
  meter(g, held);
  const route = await routeLive(g, host.el, { dry: src.node, wet: held.output, from: { get frames() { return into?.frames ?? 0; } } });
  into = await graphInput(ctx, { rings: intoRings });
  src.node.connect(into.node);
  host.control = (name) => { if (name === 'oversampling') host.restart(); };
  host.screenLabel.textContent = `live · decimator → upsampler at ×${2 ** o}: in band-limited, then interpolated`;
  host.say('Live runs at one rate: Render compares the distortion with and without oversampling');
  return { delay: () => route.delay(), tick: () => { route.tick(); spectrum(host.canvas, g.analyser); }, stop: () => { route.stop(); host.control = null; src.stop(); } };
}
