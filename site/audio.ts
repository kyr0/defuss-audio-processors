/** Audio plumbing of the docs page: the input recordings, one AudioContext per session, the master chain and the one
 * session that may play at a time. A session owns its context and closes it when it ends, which also ends the
 * AudioWorklet processors it started. VERIFIED: the package's processors (src/worklet.ts) return true from every
 * process() call, so a live node runs until its context closes; one shared context would keep every node a visitor
 * ever started. */
import { decodeWav as decode, encodeWav as wavBytes, graphInput, RingReader, type Recording as ModuleRecording } from 'defuss-audio-processors';

export { RingReader };

export const RATE = 48000;
export type Input = 'keys' | 'groove' | 'voice' | 'plucks' | 'song' | 'mic';
export const RECORDINGS = ['keys', 'groove', 'voice', 'plucks', 'song'] as const;
export type RecordingName = (typeof RECORDINGS)[number];

export interface Recording {
  sampleRate: number;
  channels: Float32Array[];
}

/** Decodes a WAV (the package's decoder; docs/audio/*.wav are 16-bit PCM). */
export const decodeWav = (bytes: Uint8Array): Recording => decode(bytes) as Recording; // fresh arrays, so mutable

/** Encodes channels as a 32-bit float WAV, for the download of a render (the package's encoder, the recorders'). */
export const encodeWav = (sampleRate: number, channels: readonly Float32Array[]): Blob => new Blob([wavBytes(sampleRate, channels) as BlobPart], { type: 'audio/wav' });

const cache = new Map<RecordingName, Promise<Recording>>();
let lm1: Promise<ModuleRecording> | null = null;
/** A pack as defuss-music-workstation lists it for the web (its dist/collections.json): the Brotli-packed file, and the
 * size and SHA-256 of the pack it unpacks to. */
interface Collection { label: string; url: string; size: number; sha256: string }
const hex = async (bytes: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
/** The LM-1's collection: the first the package lists (Libre Studio, audio/lm1/, copied by scripts/build-docs.ts),
 * fetched, unpacked by defuss-brotli (Chromium's DecompressionStream has no Brotli) and checked against its listed size
 * and SHA-256 once, as its module takes it (defuss-audio-processors/producers/lm1 lm1Collection). */
export function lm1Collection(): Promise<ModuleRecording> {
  lm1 ??= (async () => {
    const list = new URL('./audio/lm1/collections.json', document.baseURI);
    const get = async (url: URL) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url.pathname}: HTTP ${res.status}`);
      return res;
    };
    const [c] = (await (await get(list)).json()) as Collection[];
    if (!c) throw new Error(`${list.pathname}: no collection`);
    const [packed, brotli, m] = await Promise.all([get(new URL(c.url, list)).then((r) => r.arrayBuffer()), import('defuss-brotli/decompressor'), import('defuss-audio-processors/producers/lm1')]);
    await brotli.init();
    const pack = brotli.decompress(new Uint8Array(packed), { maxOutputSize: c.size }) as Uint8Array<ArrayBuffer>;
    if (pack.length !== c.size || (await hex(pack)) !== c.sha256) throw new Error(`${c.url}: not the pack its list describes`);
    return m.lm1Collection(pack.buffer, RATE);
  })();
  lm1.catch(() => { lm1 = null; });
  return lm1;
}

/** The recording a module plays (PatchHost.sample): the LM-1's collection, else a sample source's recording. */
export const sampleFor = (module: string, name: RecordingName): Promise<ModuleRecording> => (module === 'lm1' ? lm1Collection() : recording(name));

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

export interface Session {
  card: string;
  mode: 'live' | 'offline';
  graph: Graph;
  /** Called on every screen frame (20 a second, ui/draw animate) while the session runs. */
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
