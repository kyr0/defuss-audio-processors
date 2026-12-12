/** Shaper facades (plans/01-existing-processors-20261210-bfd26955.md A4): rack documents that a host plays with
 * renderRack, liveRack or RackSlot, built from the rack's own pieces. `volumeShaperRack` moves a gain by a drawn curve,
 * `widthShaperRack` the stereo width, `filterMovementRack` a filter's cutoff in octaves (a curve or, as an auto-wah,
 * an envelope follower on the input); each runs on the rack's clock (project, free or one-shot) and can restart on
 * each MIDI note or each hit of the input, and the volume and width shapers can work in three bands (splitBands).
 * Why rack documents rather than a module of their own: the curve, the trigger and the bands are the rack's, so a
 * facade is a few nodes and cables a host can still edit, save as a .drack and render offline, sample for sample as live.
 * VERIFIED: tests/shapers.test.ts. */
import { CROSSOVER, splitBands } from './bands.ts';
import type { Curve } from './curve.ts';
import type { ParamRange } from './modulation.ts';
import type { AudioCable, CurveSync, ModCable, RackDoc, RackNode, TriggerCable } from './rack.ts';

/** The export paths a facade may name, which `RackOptions.processors` must hold: the crossover for bands, the follower
 * for retriggering on the input and for an auto-wah. */
export const SHAPER_PROCESSORS = [CROSSOVER, 'modulators/envelope_follower'] as const;

/** What restarts a free or one-shot curve: each MIDI note-on (a midi node `keys`, fed by `midi` events), or each hit
 * of the rack's input that rises to `thresholdDb` (an envelope follower `detector`, peak, 1 ms attack, 50 ms release). */
export type Retrigger = { from: 'midi' } | { from: 'input'; thresholdDb?: number };

interface Clocked {
  /** How the curve's phase moves (default project; one-shot when retriggered). */
  sync?: CurveSync;
  retrigger?: Retrigger;
}

const unit: ParamRange = { min: 0, max: 1, scale: { kind: 'linear' } };
const fail = (why: string): never => {
  throw new RangeError(`shapers: ${why}`);
};

/** The curve node `id` and what retriggers it. */
function clocked(id: string, curve: Curve, o: Clocked): { nodes: RackNode[]; audio: AudioCable[]; triggers: TriggerCable[] } {
  const sync = o.sync ?? (o.retrigger ? 'oneshot' : 'project');
  if (o.retrigger && sync === 'project') fail('a retriggered curve runs free or one-shot');
  const nodes: RackNode[] = [{ id, kind: 'curve', curve, sync }], audio: AudioCable[] = [], triggers: TriggerCable[] = [];
  if (o.retrigger?.from === 'midi') {
    nodes.push({ id: 'keys', kind: 'midi' });
    triggers.push({ from: 'keys', to: id });
  } else if (o.retrigger?.from === 'input') {
    // the follower maps low..high dB onto 0..1, so its midpoint, the trigger's 0.5, is the threshold
    const db = o.retrigger.thresholdDb ?? -24;
    if (!(db >= -50 && db <= -1)) fail('a retrigger threshold from -50 to -1 dB');
    nodes.push({ id: 'detector', kind: 'processor', processor: 'modulators/envelope_follower', params: { attack: 0.001, release: 0.05, detector: 0, low: 2 * db, high: 0 } });
    audio.push({ from: 'input', to: 'detector' });
    triggers.push({ from: 'detector', to: id });
  }
  return { nodes, audio, triggers };
}

export interface VolumeShaper extends Clocked {
  /** The level over a cycle: 1 is full volume, 0 the floor. Unipolar, one gain for both channels (no stereo phase). */
  curve: Curve;
  /** The gain is 1 - depth + depth x curve (0 to 1, default 1)... */
  depth?: number;
  /** ...or set by the floor, the gain where the curve is 0, in dB (-120 to 0): depth = 1 - 10^(floorDb / 20). */
  floorDb?: number;
  /** Three bands split at two crossovers (Hz), each with its own depth (0 leaves a band alone) and, if given, its
   * own curve. */
  bands?: { crossovers: readonly [number, number]; depth: readonly [number, number, number]; curves?: readonly [Curve, Curve, Curve] };
}

const depthOf = (o: { depth?: number; floorDb?: number }) => {
  if (o.depth !== undefined && o.floorDb !== undefined) fail('depth or floorDb, not both');
  const depth = o.floorDb !== undefined ? (o.floorDb >= -120 && o.floorDb <= 0 ? 1 - 10 ** (o.floorDb / 20) : fail('floorDb from -120 to 0')) : o.depth ?? 1;
  if (!(depth >= 0 && depth <= 1)) fail('depth from 0 to 1');
  return depth;
};

const checkCurveFor = (curve: Curve, what: string) => {
  if (curve.domain !== 'unipolar') fail(`${what}: a unipolar curve`);
  if (curve.stereoPhase) fail(`${what}: one curve for both channels (no stereo phase)`);
};

/** A volume shaper: the input times g = 1 - depth + depth x curve per sample (a gain node `gain` moved by the curve
 * node `shape`), or per band (`low`, `mid`, `high`, curves `shape`, `shapeMid`, `shapeHigh`). Depth 0 copies the
 * input bit for bit; three bands at depth 0 give the crossovers' allpasses. */
export function volumeShaperRack(o: VolumeShaper): RackDoc {
  checkCurveFor(o.curve, 'volumeShaperRack');
  const clock = clocked('shape', o.curve, o);
  if (!o.bands) {
    const depth = depthOf(o);
    return {
      nodes: [...clock.nodes, { id: 'gain', kind: 'gain', gain: 1 - depth }],
      audio: [...clock.audio, { from: 'input', to: 'gain' }, { from: 'gain', to: 'output' }],
      mod: [{ from: 'shape', to: 'gain', param: 'gain', amount: depth, range: unit }],
      triggers: clock.triggers,
    };
  }
  const { crossovers, depth, curves } = o.bands, ids = ['low', 'mid', 'high'] as const, shapes = ['shape', 'shapeMid', 'shapeHigh'];
  depth.forEach((d) => depthOf({ depth: d }));
  const nodes: RackNode[] = [...clock.nodes], triggers = [...clock.triggers];
  if (curves) {
    curves.forEach((c) => checkCurveFor(c, 'volumeShaperRack'));
    nodes[0] = { id: 'shape', kind: 'curve', curve: curves[0], sync: (nodes[0] as { sync: CurveSync }).sync };
    for (const k of [1, 2]) {
      nodes.push({ id: shapes[k]!, kind: 'curve', curve: curves[k]!, sync: (nodes[0] as { sync: CurveSync }).sync });
      for (const t of clock.triggers) triggers.push({ ...t, to: shapes[k]! });
    }
  }
  const split = splitBands('bands', 'input', crossovers, ids);
  return {
    nodes: [...nodes, ...split.nodes, ...ids.map((id, k): RackNode => ({ id, kind: 'gain', gain: 1 - depth[k]! }))],
    audio: [...clock.audio, ...split.audio, ...ids.map((id): AudioCable => ({ from: id, to: 'output' }))],
    mod: ids.map((id, k): ModCable => ({ from: curves ? shapes[k]! : 'shape', to: id, param: 'gain', amount: depth[k]!, range: unit })),
    triggers,
  };
}

export interface WidthShaper extends Clocked {
  /** Over a cycle: 0 gives the width `from`, 1 the width `to`. Unipolar. */
  curve: Curve;
  /** Widths (0 mono, 1 unchanged, up to 4) at the curve's 0 and 1 (default 0 and 2). */
  range?: readonly [number, number];
  /** Three bands, each with its own width range ([1, 1] leaves a band alone; [0, 0] makes it mono). */
  bands?: { crossovers: readonly [number, number]; ranges: readonly [readonly [number, number], readonly [number, number], readonly [number, number]] };
}

/** A width shaper: M/S width per sample (rack width nodes), moved by the curve over a range, in one band (`width`) or
 * three (`low`, `mid`, `high`). A range of [1, 1] copies the band bit for bit. */
export function widthShaperRack(o: WidthShaper): RackDoc {
  checkCurveFor(o.curve, 'widthShaperRack');
  const clock = clocked('shape', o.curve, o), range: ParamRange = { min: 0, max: 4, scale: { kind: 'linear' } };
  const check = ([a, b]: readonly [number, number]) => (a >= 0 && a <= 4 && b >= 0 && b <= 4 ? [a, b] as const : fail('widths from 0 to 4'));
  const node = (id: string, r: readonly [number, number]): { node: RackNode; mod: ModCable } => {
    const [from, to] = check(r);
    return { node: { id, kind: 'width', width: from }, mod: { from: 'shape', to: id, param: 'width', amount: (to - from) / 4, range } };
  };
  if (!o.bands) {
    const w = node('width', o.range ?? [0, 2]);
    return { nodes: [...clock.nodes, w.node], audio: [...clock.audio, { from: 'input', to: 'width' }, { from: 'width', to: 'output' }], mod: [w.mod], triggers: clock.triggers };
  }
  const ids = ['low', 'mid', 'high'] as const, split = splitBands('bands', 'input', o.bands.crossovers, ids), bands = ids.map((id, k) => node(id, o.bands!.ranges[k]!));
  return {
    nodes: [...clock.nodes, ...split.nodes, ...bands.map((b) => b.node)],
    audio: [...clock.audio, ...split.audio, ...ids.map((id): AudioCable => ({ from: id, to: 'output' }))],
    mod: bands.map((b) => b.mod),
    triggers: clock.triggers,
  };
}

export interface FilterMovement extends Clocked {
  /** The filter, by export path (default filters/trapezoidal_svf), and its parameters. */
  processor?: string;
  params?: Readonly<Record<string, number>>;
  /** The cutoff the movement starts from, Hz. */
  cutoff: number;
  /** Octaves the source moves the cutoff at its full value (negative: down). */
  octaves: number;
  /** The cutoff stays within these, Hz (default 20 and 20000; set the upper one to 0.49 of the sample rate). */
  limits?: readonly [number, number];
  /** What moves it: a curve (unipolar: up from the base; bipolar, or `signed`, both ways)... */
  curve?: Curve;
  signed?: boolean;
  /** ...or, as an auto-wah, an envelope follower on the input (attack and release in seconds, the level from `lowDb`
   * to 0 dBFS onto 0..1), optionally keyed through a high-pass at `keyHighpass` Hz. */
  follower?: { attack?: number; release?: number; lowDb?: number; keyHighpass?: number };
}

/** A filter whose cutoff moves in octaves: f = clamp(cutoff x 2^(octaves x s), limits) for the source's value s, through
 * a cable whose range is the limits on an exponential scale (one turn spans log2(high / low) octaves). The cutoff
 * steps every 64 frames, the engine's modulation step (MOD_STEP), and the filter smooths it as it smooths a knob. */
export function filterMovementRack(o: FilterMovement): RackDoc {
  const [low, high] = o.limits ?? [20, 20000], processor = o.processor ?? 'filters/trapezoidal_svf';
  if (!(low > 0 && high > low && o.cutoff >= low && o.cutoff <= high)) fail('limits 0 < low < high around the cutoff');
  if (!Number.isFinite(o.octaves)) fail('octaves');
  if (!!o.curve === !!o.follower) fail('a curve or a follower');
  const range: ParamRange = { min: low, max: high, scale: { kind: 'exponential' } }, amount = o.octaves / Math.log2(high / low);
  if (Math.abs(amount) > 1) fail(`at most ${Math.log2(high / low).toFixed(2)} octaves within the limits`);
  const filter: RackNode = { id: 'filter', kind: 'processor', processor, params: { ...o.params, cutoff: o.cutoff } };
  if (o.curve) {
    const clock = clocked('shape', o.curve, o), map = o.signed && o.curve.domain === 'unipolar' ? { map: 'signed' as const } : {};
    return {
      nodes: [...clock.nodes, filter],
      audio: [...clock.audio, { from: 'input', to: 'filter' }, { from: 'filter', to: 'output' }],
      mod: [{ from: 'shape', to: 'filter', param: 'cutoff', amount, range, ...map }],
      triggers: clock.triggers,
    };
  }
  const f = o.follower!, keyed = f.keyHighpass !== undefined;
  const nodes: RackNode[] = [filter, { id: 'follower', kind: 'processor', processor: 'modulators/envelope_follower', params: { attack: f.attack ?? 0.005, release: f.release ?? 0.1, detector: 0, low: f.lowDb ?? -48, high: 0 } }];
  if (keyed) nodes.push({ id: 'key', kind: 'processor', processor: 'filters/trapezoidal_svf', params: { mode: 1, cutoff: f.keyHighpass! } });
  return {
    nodes,
    audio: [{ from: 'input', to: 'filter' }, { from: 'filter', to: 'output' }, ...(keyed ? [{ from: 'input', to: 'key' }, { from: 'key', to: 'follower' }] : [{ from: 'input', to: 'follower' }])],
    mod: [{ from: 'follower', to: 'filter', param: 'cutoff', amount, range }],
  };
}

export interface PitchShaper extends Clocked {
  /** What moves the pitch: unipolar from 0 up, bipolar (or `signed`) both ways. */
  curve: Curve;
  signed?: boolean;
  /** Semitones at the curve's full value (-24 to 24). */
  semitones: number;
  /** pitch_shifter's other parameters (formant: 1 keeps the formants, a Pitch Shaper's formant lock). */
  params?: Readonly<Record<string, number>>;
}

/** A pitch shaper (plans/01 A6: "Pitch Shaper reuses pitch/cents modulation and the existing phase vocoder"): a curve
 * moves pitch_shifter's `semitones` by `semitones` at its full value (a cable whose range is the parameter's, -24 to
 * 24, one turn 48 semitones), at the engine's 64-frame modulation steps; the shifter applies each step at its hops. */
export function pitchShaperRack(o: PitchShaper): RackDoc {
  return shiftRack(o, 'semitones', 24, o.semitones);
}

/** A formant shifter (plans/01 A6: "a Formant Shifter facing can use semitones = 0 plus formantShift"): the curve
 * moves `formantShift` (-12 to 12 semitones) by `semitones` at its full value, the pitch staying put. */
export function formantShiftRack(o: PitchShaper): RackDoc {
  return shiftRack({ ...o, params: { ...o.params, semitones: 0 } }, 'formantShift', 12, o.semitones);
}

function shiftRack(o: PitchShaper, param: string, half: number, by: number): RackDoc {
  if (!(Math.abs(by) <= half)) fail(`${param}: at most ${half} semitones`);
  const clock = clocked('shape', o.curve, o), map = o.signed && o.curve.domain === 'unipolar' ? { map: 'signed' as const } : {};
  return {
    nodes: [...clock.nodes, { id: 'shifter', kind: 'processor', processor: 'effects/pitch_shifter', params: { ...o.params } }],
    audio: [...clock.audio, { from: 'input', to: 'shifter' }, { from: 'shifter', to: 'output' }],
    mod: [{ from: 'shape', to: 'shifter', param, amount: by / (2 * half), range: { min: -half, max: half, scale: { kind: 'linear' } }, ...map }],
    triggers: clock.triggers,
  };
}
