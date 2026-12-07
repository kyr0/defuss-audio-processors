/** Audio plumbing of the docs page: the input recordings, one AudioContext per session, the master chain and the one
 * session that may play at a time. A session owns its context and closes it when it ends, which also ends the
 * AudioWorklet processors it started. VERIFIED: the package's processors (src/worklet.ts) return true from every
 * process() call, so a live node runs until its context closes; one shared context would keep every node a visitor
 * ever started. */
import { graphInput, RingBuffer } from 'defuss-audio-processors';

export const RATE = 48000;
export type Input = 'keys' | 'groove' | 'voice' | 'plucks' | 'song' | 'mic';
export const RECORDINGS = ['keys', 'groove', 'voice', 'plucks', 'song'] as const;
export type RecordingName = (typeof RECORDINGS)[number];

export interface Recording {
  sampleRate: number;
  channels: Float32Array[];
}

/** Decodes a 16-bit PCM WAV, the format of docs/audio/*.wav. */
export function decodeWav(bytes: Uint8Array): Recording {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a RIFF/WAVE file');
  let format: { channels: number; sampleRate: number; bits: number; type: number } | undefined;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = view.getUint32(at + 4, true);
    if (tag(at) === 'fmt ') format = { type: view.getUint16(at + 8, true), channels: view.getUint16(at + 10, true), sampleRate: view.getUint32(at + 12, true), bits: view.getUint16(at + 22, true) };
    if (tag(at) === 'data') {
      if (!format || format.type !== 1 || format.bits !== 16) throw new Error('only 16-bit PCM WAV is supported');
      const frames = size / (2 * format.channels);
      const channels = Array.from({ length: format.channels }, () => new Float32Array(frames));
      for (let i = 0; i < frames; i++)
        for (let c = 0; c < format.channels; c++) channels[c]![i] = view.getInt16(at + 8 + 2 * (i * format.channels + c), true) / 32768;
      return { sampleRate: format.sampleRate, channels };
    }
    at += 8 + size + (size & 1);
  }
  throw new Error('no data chunk');
}

/** Encodes channels as a 32-bit float WAV, for the download of a render. */
export function encodeWav(sampleRate: number, channels: readonly Float32Array[]): Blob {
  const frames = channels[0]?.length ?? 0, data = frames * channels.length * 4;
  const out = new DataView(new ArrayBuffer(44 + data));
  const put = (at: number, s: string) => [...s].forEach((ch, i) => out.setUint8(at + i, ch.charCodeAt(0)));
  put(0, 'RIFF'); out.setUint32(4, 36 + data, true); put(8, 'WAVE');
  put(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 3, true); out.setUint16(22, channels.length, true);
  out.setUint32(24, sampleRate, true); out.setUint32(28, sampleRate * channels.length * 4, true);
  out.setUint16(32, channels.length * 4, true); out.setUint16(34, 32, true);
  put(36, 'data'); out.setUint32(40, data, true);
  for (let i = 0; i < frames; i++) channels.forEach((c, k) => out.setFloat32(44 + 4 * (i * channels.length + k), c[i]!, true));
  return new Blob([out.buffer], { type: 'audio/wav' });
}

const cache = new Map<RecordingName, Promise<Recording>>();
/** One of the input recordings (RECORDINGS), fetched and decoded once. */
export function recording(name: RecordingName): Promise<Recording> {
  let r = cache.get(name);
  if (!r) {
    r = fetch(new URL(`./audio/${name}.wav`, document.baseURI)).then(async (res) => {
      if (!res.ok) throw new Error(`audio/${name}.wav: HTTP ${res.status}`);
      return decodeWav(new Uint8Array(await res.arrayBuffer()));
    });
    cache.set(name, r);
    r.catch(() => cache.delete(name));
  }
  return r;
}

export const mono = (channels: readonly Float32Array[]): Float32Array =>
  channels.length === 1 ? channels[0]! : channels[0]!.map((_, i) => channels.reduce((s, c) => s + c[i]!, 0) / channels.length);

/** True when the page may run live processors: SharedArrayBuffer needs cross-origin isolation. */
export const liveReady = () => globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer !== 'undefined';

/** The page-wide output settings. */
export const output = { volumeDb: -6 };

/** Adds a live processor to the session's SHARE readers (site/share.ts). */
export const meter = (g: Graph, live: { control: { busy: number; position: number } }) =>
  void g.meters.push(() => ({ ms: live.control.busy, frames: live.control.position }));

export interface Graph {
  context: AudioContext;
  /** Everything a session plays goes here: the volume, the overload guard, then the analyser the screens and the
   * master meter read. */
  master: GainNode;
  analyser: AnalyserNode;
  /** Views drawn on every frame from the session's audio: the card's before screen (its input) and the stereo field,
   * added by site/routing.ts for a card that has them. */
  views: (() => void)[];
  /** The footer's SHARE (site/share.ts): live, the processing time of the card's modules so far, one reader per
   * module; offline, the render's time and the frames it made. */
  meters: (() => { ms: number; frames: number })[];
  rendered: { ms: number; frames: number } | null;
}

const GUARD_RANGE = 4, GUARD_KNEE = 0.9;
/** The overload guard's curve over input/GUARD_RANGE in [-1, 1]: the identity up to GUARD_KNEE (-0.9 dBFS), then a
 * tanh bend that approaches 1. The WaveShaperNode interpolates linearly between points, so the identity part stays
 * exact. VERIFIED: tests/site/guard.test.ts checks the identity, the bound at full scale and that the curve rises. */
export function guardCurve(points = 8193): Float32Array<ArrayBuffer> {
  return Float32Array.from({ length: points }, (_, i) => {
    const y = GUARD_RANGE * (-1 + (2 * i) / (points - 1)), a = Math.abs(y);
    return a <= GUARD_KNEE ? y : Math.sign(y) * (GUARD_KNEE + (1 - GUARD_KNEE) * Math.tanh((a - GUARD_KNEE) / (1 - GUARD_KNEE)));
  });
}

/** A context at the recordings' rate with the master chain. */
export async function graph(): Promise<Graph> {
  const context = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
  const master = new GainNode(context, { gain: 10 ** (output.volumeDb / 20) });
  const analyser = new AnalyserNode(context, { fftSize: 4096, smoothingTimeConstant: 0.6 });
  // The volume reaches +6 dB and a demo can add a signal to itself, so the master can pass full scale; the guard bends
  // overs instead of letting the output clip hard, and leaves lower levels alone, which a limiter would not. The shaper
  // reads its curve over [-1, 1], so the input is scaled by 1 / GUARD_RANGE first and the curve scales back.
  // VERIFIED: the delay line card's dry plus delayed groove at 33.1 ms peaks at 1.04 (probe, 2026-12-05).
  const scale = new GainNode(context, { gain: 1 / GUARD_RANGE });
  const guard = new WaveShaperNode(context, { curve: guardCurve(), oversample: 'none' });
  master.connect(scale).connect(guard).connect(analyser).connect(context.destination);
  await context.resume();
  return { context, master, analyser, views: [], meters: [], rendered: null };
}

export interface Source {
  node: AudioNode;
  stop(): void;
}

/** The selected input as a node: a looping recording, or the microphone. */
export async function source(g: Graph, input: Input): Promise<Source> {
  if (input === 'mic') {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    const node = new MediaStreamAudioSourceNode(g.context, { mediaStream: stream });
    return { node, stop: () => stream.getTracks().forEach((t) => t.stop()) };
  }
  return playing(g, (await recording(input)).channels, true, RATE, false);
}

/** Records `seconds` of the microphone through graphInput rings, calling `tick` with the seconds left. */
export async function take(g: Graph, seconds: number, tick: (left: number) => void): Promise<Float32Array[]> {
  const mic = await source(g, 'mic');
  const bridge = await graphInput(g.context, { channels: 1, frames: 65536 });
  mic.node.connect(bridge.node);
  const reader = new RingReader(bridge.rings), want = Math.round(seconds * RATE), out = new Float32Array(want);
  let got = 0;
  try {
    while (got < want) {
      await new Promise((r) => setTimeout(r, 50));
      const block = reader.read()[0]!, n = Math.min(block.length, want - got);
      out.set(block.subarray(0, n), got);
      got += n;
      tick((want - got) / RATE);
    }
  } finally {
    mic.stop();
  }
  return [out, out.slice()];
}

/** Plays channels recorded at `rate`, looped or once, into the master unless `toMaster` is false. */
export function playing(g: Graph, channels: readonly Float32Array[], loop: boolean, rate = RATE, toMaster = true): Source & { started: number; duration: number } {
  const buffer = new AudioBuffer({ numberOfChannels: channels.length, length: Math.max(1, channels[0]!.length), sampleRate: rate });
  channels.forEach((c, k) => buffer.copyToChannel(c as Float32Array<ArrayBuffer>, k));
  const node = new AudioBufferSourceNode(g.context, { buffer, loop });
  if (toMaster) node.connect(g.master);
  node.start();
  return { node, started: g.context.currentTime, duration: buffer.duration, stop: () => { try { node.stop(); } catch { /* already stopped */ } } };
}

/** Pops every frame waiting in output rings; the last frames hold a meter's latest readings. */
export class RingReader {
  private readonly rings: RingBuffer[];
  private buffer = new Float32Array(0);
  constructor(rings: SharedArrayBuffer[]) {
    this.rings = rings.map((r) => new RingBuffer(r, Float32Array));
  }
  /** One array per ring with the frames read now (all rings read the same count). */
  read(): Float32Array[] {
    const n = Math.min(...this.rings.map((r) => r.available_read()));
    if (this.buffer.length < n * this.rings.length) this.buffer = new Float32Array(n * this.rings.length * 2);
    return this.rings.map((r, c) => {
      const out = this.buffer.subarray(c * n, (c + 1) * n);
      r.pop(out, n);
      return out;
    });
  }
}

export interface Session {
  card: string;
  mode: 'live' | 'offline';
  graph: Graph;
  /** Called on every animation frame while the session runs. */
  tick?(): void;
  /** Seconds the live chain delays what is heard behind its input, when the session measures it (site/routing.ts). */
  delay?(): number | null;
  /** Ends the session: stops its sources and closes its context. */
  stop(): void;
}

let current: Session | null = null;
const listeners = new Set<(s: Session | null) => void>();
export const active = () => current;
export const onSession = (f: (s: Session | null) => void) => listeners.add(f);

/** Makes `session` the one playing, ending the previous one. */
export function begin(session: Session): void {
  if (current && current !== session) end(current);
  current = session;
  listeners.forEach((f) => f(session));
}

/** Ends `session` if it is the one playing (or any session without an argument). */
export function end(session: Session | null = current): void {
  if (!session) return;
  try { session.stop(); } finally {
    void session.graph.context.close().catch(() => undefined);
    if (current === session) {
      current = null;
      listeners.forEach((f) => f(null));
    }
  }
}
