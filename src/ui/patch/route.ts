/** What a module's view plays around its module, live (moved from site/routing.ts on 2026-12-09 for the patch
 * components, plans/2026-12-09_02-10_patch-components-param-cables.md M2): an on/off switch that crossfades between
 * the module's output and the input without it, a "match loudness" switch that plays the output at the input's
 * loudness (utilities/loudness_match), and the delay the live chain adds.
 *
 * On/off. Both paths play at once into two gains, and the switch moves the gains in opposite directions along the
 * same exponential (time constant FADE), so they always sum to one: no step in either signal and no dip in level. The
 * module keeps running while off, so switching it on again resumes its state (a reverb's tail, a filter's memory)
 * instead of starting cold. Live, the module's output leaves the rings later than the input enters them; the dry path
 * waits as long (a DelayNode set from the bridges' frame counters), so the two paths line up and the crossfade does not
 * comb. The delay only changes while the dry path is silent, because a jump in a DelayNode is a step in its output.
 *
 * Match loudness (the view labels it Gain compensation). Every view with an input runs loudness_match after its
 * module, with the dry input as the reference; off sets its maxGain to 0 dB, which clamps its gain to exactly 1, and on
 * sets it to 24 dB, so the gain glides between the two along the module's own smoothing (0.5 s): a switch that
 * inserted the stage would have to rebuild the chain. The match pauses while a solo or listen mode is selected (a
 * control with data-solo): such a mode plays one part of the signal at its own level on purpose.
 *
 * Why a crossfade of two running paths rather than reconnecting nodes: a reconnection switches between two signals in
 * one sample, which is the click the switch must avoid. VERIFIED: e2e/docs.ts records the master while it switches a
 * live module off and on, and reads the delay; it switches a patch node off. */
import { graphInput, graphOutput, type Bridge } from '../../live.ts';
import { audioRings } from '../../rings.ts';
import { loudnessMatch } from '../../utilities/loudness_match.ts';
import { spectrum } from '../draw.ts';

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

export const switches = (el: HTMLElement) => {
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
  /** Called every screen frame (ui/draw animate): reads the chain's lag, starts the paths once it is known, and draws the before
   * screen. */
  tick(): void;
  stop(): void;
}

/** Plays a module's paths into `output` (the master for a card; a patch node's own output, src/ui/patch/engine.ts). */
export async function routeLive(ctx: BaseAudioContext, el: HTMLElement, paths: LivePaths, output: AudioNode): Promise<LiveRoute> {
  const { power, matching, onMatch } = switches(el);
  const on = () => power?.checked !== false;
  const wetGain = new GainNode(ctx, { gain: 0 }), dryGain = new GainNode(ctx, { gain: 0 });
  wetGain.connect(output);
  dryGain.connect(output);
  const bridges: Bridge[] = [], closers: (() => void)[] = [];
  let out: Bridge | null = null, wetIn: Bridge | null = null, setMatch: ((v: number) => void) | null = null;
  // the view's before screen: the input's spectrum, beside the output's on its own screen, drawn on every tick
  const before = el.querySelector<HTMLCanvasElement>('[data-before] canvas');
  let drawBefore: (() => void) | null = null;
  if (before && paths.dry) {
    const analyser = new AnalyserNode(ctx, { fftSize: 4096, smoothingTimeConstant: 0.6 });
    paths.dry.connect(analyser);
    // a window's view leaves the page while its window is closed: nothing to draw then
    drawBefore = () => { if (before.isConnected) spectrum(before, analyser); };
  }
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
      drawBefore?.();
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
