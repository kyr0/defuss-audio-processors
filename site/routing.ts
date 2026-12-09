/** What a card plays around its module: an on/off switch that crossfades between the module's output and the input
 * without it, a "match loudness" switch that plays the output at the input's loudness (utilities/loudness_match), and
 * the delay the live chain adds, which the bottom bar shows.
 *
 * On/off. Both paths play at once into two gains, and the switch moves the gains in opposite directions along the
 * same exponential (time constant FADE), so they always sum to one: no step in either signal and no dip in level. The
 * module keeps running while off, so switching it on again resumes its state (a reverb's tail, a filter's memory)
 * instead of starting cold. Live, the module's output leaves the rings later than the input enters them; the dry path
 * waits as long (a DelayNode set from the bridges' frame counters), so the two paths line up and the crossfade does not
 * comb. The delay only changes while the dry path is silent, because a jump in a DelayNode is a step in its output.
 *
 * Match loudness (the card labels it Gain compensation, 2026-12-07). Live, every card with an input runs loudness_match after its module, with the dry input as the
 * reference; off sets its maxGain to 0 dB, which clamps its gain to exactly 1, and on sets it to 24 dB, so the gain
 * glides between the two along the module's own smoothing (0.5 s): a switch that inserted the stage would have to
 * rebuild the chain. Render renders the match too and crossfades to it like the on/off switch.
 *
 * The match pauses while a solo or listen mode is selected (a control with data-solo, site/catalog.ts SOLO): such a
 * mode plays one part of the signal at its own level on purpose, and matching it to the input would hide that.
 *
 * Why a crossfade of two running paths rather than reconnecting nodes: a reconnection switches between two signals in
 * one sample, which is the click the switch must avoid. VERIFIED: e2e/docs.ts records the master while it switches a
 * live module off and on, renders a module with the match on (within 1 LU of the input), and reads the delay. */
import { audioRings, graphInput, graphOutput, type Bridge } from 'defuss-audio-processors';
import { render as loudness } from 'defuss-audio-processors/analysis/loudness_meter';
import { loudnessMatch } from 'defuss-audio-processors/utilities/loudness_match';
import { playing, RATE, type Graph } from './audio.ts';
import { spectrum, waveform } from 'defuss-audio-processors/ui/draw';
import { tap, violins } from './stereo-field.ts';

/** The card's stereo field view, when it has one: the input's and the output's balance as violins. */
function field(g: Graph, el: HTMLElement, input: AudioNode | null, output: AudioNode = g.master): void {
  const canvas = el.querySelector<HTMLCanvasElement>('canvas[data-stereo-field]');
  if (!canvas || !input) return;
  const before = tap(g.context, input), after = tap(g.context, output);
  g.views.push(() => violins(canvas, [{ name: 'input', density: before() }, { name: 'output', density: after() }]));
}

/** Time constant of the crossfade in seconds: 99% of the way after 4.6 of them (69 ms). */
const FADE = 0.015;
/** loudness_match's range while the match is on; 0 dB holds its gain at exactly 1. */
const MATCH_DB = 24;
/** Lag readings the delay estimate takes the median of. */
const READINGS = 15;

/** Whether one of the card's solo or listen modes is selected: a control with data-solo set to one of its values. */
function soloing(el: HTMLElement): boolean {
  return [...el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-solo]')].some((c) =>
    c.dataset.solo!.split(',').includes(c instanceof HTMLInputElement && c.type === 'checkbox' ? (c.checked ? '1' : '0') : c.value));
}

const switches = (el: HTMLElement) => {
  const match = el.querySelector<HTMLInputElement>('[data-match]');
  const solos = [...el.querySelectorAll<HTMLElement>('[data-solo]')];
  /** The match is heard: switched on and no solo mode selected. The switch shows the pause as data-paused. */
  const matching = () => {
    const paused = !!match?.checked && soloing(el);
    match?.closest('.dap-switch')?.toggleAttribute('data-paused', paused);
    return !!match?.checked && !paused;
  };
  /** Calls `f` whenever what `matching` says may change; returns the removal. */
  const onMatch = (f: () => void) => {
    for (const e of [match, ...solos]) e?.addEventListener('change', f);
    return () => { for (const e of [match, ...solos]) e?.removeEventListener('change', f); };
  };
  return { power: el.querySelector<HTMLInputElement>('[data-power]'), match, matching, onMatch };
};

/** Integrated loudness in LUFS of a stereo recording (the package's loudness meter, read at the last frame). */
export async function integrated(x: readonly Float32Array[]): Promise<number> {
  const out = await loudness({ sampleRate: RATE, input: x.slice(0, 2) });
  return out[2]![out[2]!.length - 1]!;
}

export interface LivePaths {
  /** The input as it sounds without the module; null for a generator. */
  dry: AudioNode | null;
  /** The module's output: its two (stereo) rings, which the match stage reads directly, or a node. */
  wet: SharedArrayBuffer[] | AudioNode;
  /** With rings: the bridge where the input enters the ring chain they come out of (its frame counter; the bridge may
   * start after the route, see the rig's engine). */
  from?: { readonly frames: number };
  /** With a node: frames the card's ring chain holds before it; omitted when its audio passes no rings. */
  held?: () => number;
}

export interface LiveRoute {
  /** Seconds the heard path lags the input (the live chain's rings and worklets); null without an input. */
  delay(): number | null;
  /** Called every animation frame: reads the chain's lag and starts the paths once it is known. */
  tick(): void;
  stop(): void;
}

/** Plays a module's paths into `output` (the master for a card; a rig node's own output in the hero, site/rig). */
export async function routeLive(g: Graph, el: HTMLElement, paths: LivePaths, output: AudioNode = g.master): Promise<LiveRoute> {
  const ctx = g.context, { power, matching, onMatch } = switches(el);
  const on = () => power?.checked !== false;
  const wetGain = new GainNode(ctx, { gain: 0 }), dryGain = new GainNode(ctx, { gain: 0 });
  wetGain.connect(output);
  dryGain.connect(output);
  const bridges: Bridge[] = [], closers: (() => void)[] = [];
  let out: Bridge | null = null, wetIn: Bridge | null = null, setMatch: ((v: number) => void) | null = null;
  // the card's before screen: the input's spectrum, beside the output's on the card's own screen
  const before = el.querySelector<HTMLCanvasElement>('[data-before] canvas');
  if (before && paths.dry) {
    const analyser = new AnalyserNode(ctx, { fftSize: 4096, smoothingTimeConstant: 0.6 });
    paths.dry.connect(analyser);
    // a rig window's view leaves the page while its window is closed: nothing to draw then
    g.views.push(() => { if (before.isConnected) spectrum(before, analyser); });
  }
  field(g, el, paths.dry, output);
  if (paths.dry) {
    // The bridges that fill rings start last, once everything that drains them runs: a bridge pushes every quantum from
    // its creation, so one made before the match stage loaded would queue those frames for good, a delay that never
    // shrinks. VERIFIED: the rig measured 37 to 149 ms per node with the bridges first, 2026-12-09.
    const referenceRings = audioRings(2, 16384), rings = Array.isArray(paths.wet) ? paths.wet : audioRings(2, 16384);
    const m = await loudnessMatch.live(ctx, { input: [...referenceRings, ...rings], params: { maxGain: matching() ? MATCH_DB : 0 }, frames: 16384 });
    closers.push(() => m.close());
    setMatch = (v) => void m.control.set('maxGain', v);
    out = await graphOutput(ctx, { rings: m.output });
    bridges.push(out);
    out.node.connect(wetGain);
    const reference = await graphInput(ctx, { rings: referenceRings });
    bridges.push(reference);
    paths.dry.connect(reference.node);
    if (!Array.isArray(paths.wet)) {
      wetIn = await graphInput(ctx, { rings });
      bridges.push(wetIn);
      paths.wet.connect(wetIn.node);
    }
  } else if (Array.isArray(paths.wet)) {
    out = await graphOutput(ctx, { rings: paths.wet });
    bridges.push(out);
    out.node.connect(wetGain);
  } else paths.wet.connect(wetGain);
  const align = new DelayNode(ctx, { maxDelayTime: 1 });
  paths.dry?.connect(align).connect(dryGain);

  const lag = (): number | null => {
    if (!out || !(out.frames > 0)) return null;
    // without a dry path (a generator, the rig's mixer) only a ring chain from a bridge has a lag to read
    if (!paths.dry) return paths.from ? paths.from.frames - out.frames : null;
    if (wetIn) return (paths.held?.() ?? 0) + wetIn.frames - out.frames;
    return paths.from ? paths.from.frames - out.frames : null;
  };
  const readings: number[] = [];
  const estimate = () => (readings.length ? [...readings].sort((a, b) => a - b)[readings.length >> 1]! : null);
  let ready = !paths.dry, switched = -Infinity;
  const fade = (gain: GainNode, v: number) => gain.gain.setTargetAtTime(v, ctx.currentTime, FADE);
  const realign = () => { const e = estimate(); if (e !== null) align.delayTime.setValueAtTime(Math.min(1, Math.max(0, e / ctx.sampleRate)), ctx.currentTime); };
  const apply = () => {
    if (!ready) return;
    // Turning off makes the dry path audible: line it up first, while it is still silent.
    if (!on() && dryGain.gain.value < 1e-4) realign();
    fade(wetGain, on() ? 1 : 0);
    fade(dryGain, on() ? 0 : 1);
    switched = ctx.currentTime;
  };
  const toggled = () => apply();
  const matched = () => setMatch?.(matching() ? MATCH_DB : 0);
  power?.addEventListener('change', toggled);
  const unmatch = onMatch(matched);
  if (ready) apply();
  return {
    delay: () => { const e = estimate(); return e === null ? null : e / ctx.sampleRate; },
    tick: () => {
      const l = lag();
      if (l === null) return;
      readings.push(l);
      if (readings.length > READINGS) readings.shift();
      if (!ready && readings.length >= 4) { ready = true; realign(); apply(); return; }
      // While the module is on and the fade has settled, the dry path is silent: keep it lined up.
      const e = estimate()!;
      if (on() && ctx.currentTime - switched > 8 * FADE && Math.abs(e - align.delayTime.value * ctx.sampleRate) >= 32) realign();
    },
    stop: () => {
      power?.removeEventListener('change', toggled);
      unmatch();
      // a card's session closes its whole context; a rig node removed while the rig plays closes its own parts
      for (const c of closers) c();
      for (const b of bridges) b.close();
      for (const n of [wetGain, dryGain, align]) n.disconnect();
    },
  };
}

export interface OfflineRoute {
  /** The channels heard now: the input with the module off, else the output, matched or not. */
  heard(): Float32Array[];
  /** Integrated loudness of the input, the output and the matched output (LUFS); null without an input. */
  loudness: { dry: number; wet: number; matched: number } | null;
  started: number;
  duration: number;
  /** Applies the switches again (after the card picked another variant). */
  apply(): void;
  stop(): void;
}

const stereo = (x: readonly Float32Array[]) => (x.length === 1 ? [x[0]!, x[0]!] : x.slice(0, 2));
const padded = (x: readonly Float32Array[], n: number) => x.map((c) => { if (c.length >= n) return c.subarray(0, n); const p = new Float32Array(n); p.set(c); return p; });

/** Plays a render with the card's switches: the dry input, the render and the render matched to the input, looped in
 * step and crossfaded. `variants` are renders the card picks between (the upsampler's two), `pick` says which is
 * heard; `changed` hears every change of what is heard (for the download). */
export async function routeOffline(g: Graph, el: HTMLElement, o: { dry: readonly Float32Array[] | null; variants: readonly (readonly Float32Array[])[]; pick?: () => number; changed?: (heard: Float32Array[]) => void }): Promise<OfflineRoute> {
  const ctx = g.context, { power, matching, onMatch } = switches(el);
  const wets = o.variants.map(stereo), n = wets[0]![0]!.length;
  const dry = o.dry ? padded(stereo(o.dry), n) : null;
  const matcheds = dry ? await Promise.all(wets.map((w) => loudnessMatch.render({ sampleRate: RATE, input: [...dry, ...w] }))) : [];
  const loud = dry ? await Promise.all([dry, wets[0]!, matcheds[0]!].map(integrated)) : null;
  const pick = () => Math.min(wets.length - 1, Math.max(0, o.pick?.() ?? 0));
  const layers: { x: Float32Array[]; heard: () => boolean }[] = [
    ...wets.map((x, k) => ({ x, heard: () => power?.checked !== false && !matching() && pick() === k })),
    ...matcheds.map((x, k) => ({ x, heard: () => power?.checked !== false && matching() && pick() === k })),
    ...(dry ? [{ x: dry, heard: () => power?.checked === false }] : []),
  ];
  const players = layers.map((l) => {
    const p = playing(g, l.x, true, RATE, false), gain = new GainNode(ctx, { gain: l.heard() ? 1 : 0 });
    p.node.connect(gain).connect(g.master);
    return { ...p, gain, layer: l };
  });
  const heard = () => (players.find((p) => p.layer.heard()) ?? players[0]!).layer.x;
  const apply = () => {
    for (const p of players) p.gain.gain.setTargetAtTime(p.layer.heard() ? 1 : 0, ctx.currentTime, FADE);
    o.changed?.(heard());
  };
  power?.addEventListener('change', apply);
  const unmatch = onMatch(apply);
  o.changed?.(heard());
  // the card's before screen: the input's waveform with the same playhead as the output's
  const before = el.querySelector<HTMLCanvasElement>('[data-before] canvas'), first = players[0]!;
  if (before && dry) g.views.push(() => waveform(before, dry, ((ctx.currentTime - first.started) / first.duration) % 1));
  // the dry layer plays all the time, silent while the module is on: its node is the input in step with the output
  field(g, el, players.find((p) => p.layer.x === dry)?.node ?? null);
  return {
    heard, apply, started: players[0]!.started, duration: players[0]!.duration,
    loudness: loud ? { dry: loud[0]!, wet: loud[1]!, matched: loud[2]! } : null,
    stop: () => { power?.removeEventListener('change', apply); unmatch(); for (const p of players) p.stop(); },
  };
}

/** A line for the card's result area: the loudness of the input, the output and the match. */
export function loudnessLine(l: { dry: number; wet: number; matched: number }): string {
  const f = (x: number) => (x <= -119 ? 'silent' : `${x.toFixed(1)} LUFS`);
  return `Integrated loudness: input ${f(l.dry)}, module ${f(l.wet)}, matched ${f(l.matched)}. Gain compensation plays the module at the input's loudness, so on/off compares sound, not level.`;
}
