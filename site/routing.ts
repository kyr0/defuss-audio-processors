/** What a card plays around its module. Live, the library's route (src/ui/patch/route.ts: the on/off crossfade, the
 * loudness match and the delay) plus the card's stereo field. Offline, the render played with the same switches: the
 * dry input, the render and the render matched to the input, looped in step and crossfaded.
 * VERIFIED: e2e/docs.ts renders a module with the match on (within 1 LU of the input) and switches renders off and
 * on. */
import { render as loudness } from 'defuss-audio-processors/analysis/loudness_meter';
import { loudnessMatch } from 'defuss-audio-processors/utilities/loudness_match';
import { waveform } from 'defuss-audio-processors/ui/draw';
import { routeLive as route, switches, type LivePaths, type LiveRoute } from 'defuss-audio-processors/ui/patch/route';
import { playing, RATE, type Graph } from './audio.ts';
import { tap, violins } from './stereo-field.ts';

export type { LivePaths, LiveRoute };

/** The card's stereo field view, when it has one: the input's and the output's balance as violins. */
function field(g: Graph, el: HTMLElement, input: AudioNode | null, output: AudioNode = g.master): void {
  const canvas = el.querySelector<HTMLCanvasElement>('canvas[data-stereo-field]');
  if (!canvas || !input) return;
  const before = tap(g.context, input), after = tap(g.context, output);
  g.views.push(() => violins(canvas, [{ name: 'input', density: before() }, { name: 'output', density: after() }]));
}

/** Time constant of the crossfade in seconds, as the live route's (src/ui/patch/route.ts). */
const FADE = 0.015;

/** Integrated loudness in LUFS of a stereo recording (the package's loudness meter, read at the last frame). */
export async function integrated(x: readonly Float32Array[]): Promise<number> {
  const out = await loudness({ sampleRate: RATE, input: x.slice(0, 2) });
  return out[2]![out[2]!.length - 1]!;
}

/** A card's live route: the library's, with the card's stereo field. */
export async function routeLive(g: Graph, el: HTMLElement, paths: LivePaths, output: AudioNode = g.master): Promise<LiveRoute> {
  field(g, el, paths.dry, output);
  return route(g.context, el, paths, output);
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
