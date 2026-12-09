/** The sample recorder's medium (plans/2026-12-09_17-05_recorders.md): a stereo PcmStore and the take's mono copy for
 * the input chart; the input read from a graph-input bridge, each frame at its context frame (the bridge's first frame
 * plus its count), so an overdub lands where the playback was when the frame was heard; a piece played as an
 * AudioBufferSourceNode started on its frame (a late one starts that far in); WAV files written as 32-bit floats and
 * read by the browser's decoder (decodeAudioData), at the store's rate.
 * Units are frames at the store's rate, which is the context's: the store is made again at the context's rate when it
 * is empty and the rates differ.
 * VERIFIED: e2e/docs.ts records, overdubs, plays, downloads and loads in the rig. */
import { PcmStore } from '../../recorders/pcm.ts';
import type { Piece } from '../../recorders/transport.ts';
import { encodeWav } from '../../recorders/wav.ts';
import { RingReader } from '../../rings.ts';
import type { Bridge } from '../../live.ts';
import { waveChart, type Marks } from './charts.ts';
import type { Medium, MediumIo } from './recorder.ts';
import type { TimeView } from './timeline.ts';

/** The context and the bridges the sample recorder records from and plays into. */
export interface SampleIo extends MediumIo {
  /** A graph-input bridge of two channels: the recorder's input. */
  input: Bridge;
  /** Where the playback goes: the recorder's output. */
  output: AudioNode;
}

export class SampleMedium implements Medium {
  readonly kind = 'sample';
  readonly accept = '.wav,.wave,audio/wav,audio/x-wav,audio/*';
  private store: PcmStore;
  private take: PcmStore;
  private io: SampleIo | null = null;
  private reader: RingReader | null = null;
  /** Frames read from the bridge so far. */
  private read = 0;
  private sources = new Set<AudioBufferSourceNode>();

  /** `seconds`: the store's limit (default 10 minutes). */
  constructor(rate = 48000, private readonly seconds = 600) {
    this.store = new PcmStore(2, rate, rate * seconds);
    this.take = new PcmStore(1, rate, rate * seconds);
  }

  get unit(): number {
    return this.store.sampleRate;
  }

  /** 20 pixels a sample at the deepest zoom. */
  get minPerPx(): number {
    return 1 / (this.unit * 20);
  }

  length = () => this.store.length;
  takeLength = () => this.take.length;

  clear(): void {
    this.store.clear();
    this.take.clear();
  }

  newTake(): void {
    this.take.clear();
  }

  attach(io: MediumIo | null): void {
    this.io = io as SampleIo | null;
    this.reader = this.io ? new RingReader(this.io.input.rings) : null;
    this.read = 0;
    const rate = this.io?.context.sampleRate;
    if (rate && rate !== this.unit && !this.store.length) {
      this.store = new PcmStore(2, rate, rate * this.seconds);
      this.take = new PcmStore(1, rate, rate * this.seconds);
    }
  }

  record(where: ((t: number) => number) | null): boolean {
    const io = this.io, frames = this.reader?.read();
    if (!io || !frames?.length) return true;
    const n = frames[0]!.length, rate = io.context.sampleRate, first = (io.input.first ?? 0) + this.read;
    this.read += n;
    if (!where || !n) return true;
    let full = false;
    const write = (at: number, chunk: Float32Array[]) => { if (this.store.write(at, chunk) < chunk[0]!.length) full = true; };
    // a block of a render quantum maps to one run of the store, forward or backward, except where a pass begins
    for (let k = 0; k < n; k += 128) {
      const m = Math.min(128, n - k), a = where((first + k) / rate), b = where((first + k + m - 1) / rate);
      const block = frames.map((c) => c.subarray(k, k + m));
      if (Math.abs(b - a - (m - 1)) < 0.5) write(Math.round(a), block);
      else if (Math.abs(a - b - (m - 1)) < 0.5) write(Math.round(b), block.map((c) => c.slice().reverse()));
      else for (let i = 0; i < m; i++) write(Math.round(where((first + k + i) / rate)), block.map((c) => c.subarray(i, i + 1)));
    }
    const mono = frames.length > 1 ? frames[0]!.map((v, i) => (v + frames[1]![i]!) / 2) : frames[0]!;
    this.take.write(this.take.length, [mono]);
    return !full;
  }

  play(piece: Piece, when: number): void {
    const io = this.io;
    if (!io) return;
    const ctx = io.context, lo = Math.round(Math.min(piece.from, piece.to)), n = Math.round(Math.abs(piece.to - piece.from));
    if (n <= 0) return;
    const data = this.store.read(lo, n);
    if (piece.reverse) for (const c of data) c.reverse();
    const buffer = new AudioBuffer({ length: n, numberOfChannels: data.length, sampleRate: this.unit });
    data.forEach((c, k) => buffer.copyToChannel(c as Float32Array<ArrayBuffer>, k));
    const source = new AudioBufferSourceNode(ctx, { buffer });
    source.connect(io.output);
    const late = ctx.currentTime - when;
    if (late > 0) source.start(0, late);
    else source.start(when);
    this.sources.add(source);
    source.onended = () => { source.disconnect(); this.sources.delete(source); };
  }

  halt(at: number): void {
    for (const s of this.sources) { try { s.stop(at); } catch { /* already stopped */ } }
    this.sources.clear();
  }

  drawStore(canvas: HTMLCanvasElement, view: TimeView, marks: Marks): void {
    waveChart(canvas, this.store, view, { ruler: true, marks });
  }

  drawTake(canvas: HTMLCanvasElement, view: TimeView): void {
    waveChart(canvas, this.take, view);
  }

  async load(file: File): Promise<string> {
    const bytes = await file.arrayBuffer();
    // the browser's decoder, resampled to the store's rate
    const audio = await new OfflineAudioContext(2, 1, this.unit).decodeAudioData(bytes);
    const channels = Array.from({ length: Math.min(2, audio.numberOfChannels) }, (_, k) => audio.getChannelData(k));
    this.clear();
    const kept = this.store.write(0, channels);
    const seconds = (kept / this.unit).toFixed(1);
    return kept < audio.length ? `Loaded ${file.name}: its first ${seconds} s (the store's limit).` : `Loaded ${file.name} (${seconds} s).`;
  }

  file(): { blob: Blob; name: string } {
    return { blob: new Blob([encodeWav(this.unit, this.store.channelsData()) as BlobPart], { type: 'audio/wav' }), name: 'sample-recorder.wav' };
  }
}
