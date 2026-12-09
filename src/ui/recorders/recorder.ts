/** A recorder's controller (plans/2026-12-09_17-05_recorders.md R2 to R14, D1, D2): the transport buttons, the two
 * charts and their zoom, the playhead and the loop region, the file it loads and the one it downloads. The store and
 * what is kind-specific (audio or MIDI: recording, playing a piece, drawing, the file format) belong to a medium
 * (sample.ts, midi.ts), so both recorders behave alike by construction.
 * The store lives in the page, not in the audio graph: a recorder keeps its take while the patch stops, and loads,
 * draws, downloads and clears without one. A patch (or a docs card) attaches it to a context to record and play.
 * Recording follows the playback: input that arrives while the transport plays lands where the playhead was when it
 * arrived (an overdub that wraps inside a looping region, as a looper pedal's does); otherwise it runs on from the
 * playhead. Either way it adds to the store (D1); Clear starts a new one.
 * VERIFIED: e2e/docs.ts records, plays, loops, reverses, overdubs, loads, downloads and clears in the rig. */
import { animate } from '../draw.ts';
import type { Playback } from '../../recorders/passes.ts';
import { Transport, type Piece } from '../../recorders/transport.ts';
import { fit, follow, clampView, timeAt, zoomAt, type Limits, type TimeView } from './timeline.ts';
import type { Marks } from './charts.ts';

/** What a recorder records into and plays from: a store in units (frames, or seconds for MIDI). */
export interface Medium {
  readonly kind: 'sample' | 'midi';
  /** Units per second: the sample rate, or 1. */
  readonly unit: number;
  /** The deepest zoom, in seconds per pixel. */
  readonly minPerPx: number;
  /** The file types the file input accepts. */
  readonly accept: string;
  /** The store's length, and the take's (what the left chart shows), in units. */
  length(): number;
  takeLength(): number;
  /** Empties the store and the take. */
  clear(): void;
  /** Starts a new take (the left chart's). */
  newTake(): void;
  /** Takes the context it records and plays in; null lets it go. */
  attach(io: MediumIo | null): void;
  /** Writes what arrived since the last call: input at context time t goes to store unit `where(t)`, or nowhere while
   * `where` is null (it is dropped). Returns false when the store is full (the cap). */
  record(where: ((t: number) => number) | null): boolean;
  /** Plays a piece of the store at context time `when` (seconds). */
  play(piece: Piece, when: number): void;
  /** Stops all it plays, at context time `at`. */
  halt(at: number): void;
  drawStore(canvas: HTMLCanvasElement, view: TimeView, marks: Marks): void;
  drawTake(canvas: HTMLCanvasElement, view: TimeView): void;
  /** Pans the chart's other axis (the piano roll's rows) by `dy` CSS pixels; false when it has none. */
  scroll?(chart: 'input' | 'store', dy: number): boolean;
  /** Reads a file into the store, replacing it; the message to show. */
  load(file: File): Promise<string>;
  /** The store as a file. */
  file(): { blob: Blob; name: string };
}

/** The context a medium records and plays in. */
export interface MediumIo {
  context: BaseAudioContext;
}

/** What a recorder needs from its host while it plays: the context and the position input (0 to 1, the knob plus its
 * cables). */
export interface RecorderIo extends MediumIo {
  position(): number;
}

/** Seconds scheduled ahead of the clock, and between two pumps of the scheduler. */
const AHEAD = 0.3, PUMP = 25;
/** Seconds the input chart shows while it records, until it is zoomed. */
const TAKE_WINDOW = 4;

const $ = <T extends Element>(root: Element, sel: string) => root.querySelector<T>(sel)!;

export class Recorder {
  private io: RecorderIo | null = null;
  private readonly transport: Transport;
  private playhead = 0;
  private region: { start: number; end: number } | null = null;
  private recording = false;
  /** Where the last Play or Record started (Stop goes back there), in units. */
  private mark = 0;
  /** While recording without playback: the store unit and context second it started at. */
  private linear: { at: number; t: number } | null = null;
  private last: { at: number; t: number } | null = null;
  private storeView: TimeView = { start: 0, perPx: 0 };
  private takeView: TimeView = { start: 0, perPx: 0 };
  /** The zoom each chart was given, in seconds per pixel: 0 shows the whole take (its fit button), -1 the input's
   * default (its last TAKE_WINDOW seconds). A chart shows less only while its take is shorter, so a take that grows
   * keeps the zoom it was given. */
  private want = { input: -1, store: 0 };
  private pump: ReturnType<typeof setInterval> | null = null;
  private stopDraw: (() => void) | null = null;
  private dirty = true;
  private readonly charts: { input: HTMLCanvasElement; store: HTMLCanvasElement };
  private readonly resized = new ResizeObserver(() => this.paint());

  constructor(readonly root: HTMLElement, readonly medium: Medium) {
    this.transport = new Transport(medium.unit);
    this.charts = { input: $(root, '[data-rec-chart="input"] canvas'), store: $(root, '[data-rec-chart="store"] canvas') };
    this.wire();
    this.update();
    // a chart drawn while its window was closed had no size: draw again when it gets one
    this.resized.observe(this.charts.store);
  }

  // --- what the host calls

  /** Attaches the recorder to a playing patch (or card); null detaches it, which stops it. */
  attach(io: RecorderIo | null): void {
    if (!io) this.stop();
    this.io = io;
    this.medium.attach(io);
    if (this.pump) clearInterval(this.pump);
    this.stopDraw?.();
    this.pump = io ? setInterval(() => this.step(), PUMP) : null;
    this.stopDraw = io ? animate(() => this.draw()) : null;
    this.update();
    this.paint();
  }

  /** The playback plan from the buttons and the region, in units. */
  plan(): Playback {
    const u = this.medium.unit;
    return { length: this.medium.length(), region: this.region && { start: this.region.start * u, end: this.region.end * u }, loop: this.pressed('loop'), reverse: this.pressed('reverse') };
  }

  // --- the transport

  private now(): number {
    return (this.io?.context.currentTime ?? 0) * this.medium.unit;
  }

  private position(): number | null {
    return this.pressed('positional') && this.io ? Math.min(1, Math.max(0, this.io.position())) : null;
  }

  play(): void {
    if (!this.io) return this.say('Start the patch to play.');
    if (this.transport.playing) return;
    const when = this.now() + 0.05 * this.medium.unit;
    if (!this.transport.start(when, this.plan(), this.playhead * this.medium.unit, this.position())) return this.say('Nothing to play yet.');
    this.mark = this.playhead * this.medium.unit;
    this.step();
    this.update();
  }

  /** Pauses playback where the playhead is; recording goes on from there. */
  pause(): void {
    if (!this.transport.playing) return;
    const at = this.transport.at(this.now());
    this.medium.halt(this.now() / this.medium.unit);
    this.transport.stop();
    if (at !== null) this.playhead = at / this.medium.unit;
    if (this.recording) this.linear = null;
    this.update();
  }

  record(on = !this.recording): void {
    if (on && !this.io) return this.say('Start the patch to record.');
    if (on === this.recording) return;
    this.recording = on;
    this.linear = null;
    this.last = null;
    if (on) {
      this.medium.newTake();
      if (!this.transport.playing) this.mark = this.playhead * this.medium.unit;
      this.takeView = { start: 0, perPx: 0 };
      this.want.input = -1;
    }
    this.update();
  }

  /** Ends recording and playback; the playhead goes back to where they started. */
  stop(): void {
    const was = this.transport.playing || this.recording;
    this.recording = false;
    this.linear = null;
    if (this.transport.playing) { this.medium.halt(this.now() / this.medium.unit); this.transport.stop(); }
    if (was) this.playhead = Math.min(this.mark, this.medium.length()) / this.medium.unit;
    this.update();
  }

  /** One pump: writes the input that arrived, schedules the pieces due within AHEAD, notices the end of a pass. */
  private step(): void {
    if (!this.io) return;
    const u = this.medium.unit, now = this.now();
    const where = this.recording ? (t: number) => {
      const at = this.transport.at(t * u);
      if (at !== null) { this.linear = null; this.last = { at, t }; return at; }
      // no playback here: run on from the playhead, or from where the playback left off
      this.linear ??= this.last ? { at: this.last.at + (t - this.last.t) * u, t } : { at: this.playhead * u, t };
      return this.linear.at + (t - this.linear.t) * u;
    } : null;
    if (!this.medium.record(where)) { this.record(false); this.say('The take stopped at the store\'s limit.'); }
    if (this.transport.playing) {
      for (const piece of this.transport.schedule(now + AHEAD * u, this.plan(), () => this.position())) this.medium.play(piece, piece.when / u);
      this.transport.prune(now - u);
      if (this.transport.ended(now)) {
        this.transport.stop();
        this.playhead = this.mark / u;
        this.update();
      }
    }
    if (this.recording) this.dirty = true;
  }

  // --- the charts

  private width(canvas: HTMLCanvasElement): number {
    return Math.max(1, canvas.clientWidth - (this.medium.kind === 'midi' ? 34 : 0));
  }

  private limits(length: number): Limits {
    return { min: this.medium.minPerPx, duration: length / this.medium.unit };
  }

  /** The current playhead in seconds: the transport's while it plays. */
  private head(): number {
    const at = this.transport.playing ? this.transport.at(this.now()) : null;
    return at !== null ? at / this.medium.unit : this.recording && this.linear ? (this.linear.at + (this.now() - this.linear.t * this.medium.unit)) / this.medium.unit : this.playhead;
  }

  private draw(): void {
    if (!this.dirty && !this.transport.playing && !this.recording) return;
    this.dirty = false;
    const { input, store } = this.charts;
    if (store.clientWidth > 0) {
      const l = this.limits(this.medium.length()), w = this.width(store);
      this.storeView = this.want.store ? clampView({ start: this.storeView.start, perPx: this.want.store }, l, w) : fit(l, w);
      this.medium.drawStore(store, this.storeView, { playhead: this.head(), region: this.region });
      this.root.dataset.recZoom = String(this.storeView.perPx);
    }
    if (input.clientWidth > 0) {
      const l = this.limits(this.medium.takeLength()), w = this.width(input);
      // the input shows its last 4 s by default, scrolling while it records
      const v = { start: this.takeView.start, perPx: this.want.input > 0 ? this.want.input : this.want.input < 0 ? TAKE_WINDOW / w : fit(l, w).perPx };
      this.takeView = this.recording ? follow(v, l, w) : clampView(v, l, w);
      this.medium.drawTake(input, this.takeView);
      this.root.dataset.recTakeZoom = String(this.takeView.perPx);
    }
    this.root.dataset.recPlayhead = this.head().toFixed(4);
    this.root.dataset.recLength = (this.medium.length() / this.medium.unit).toFixed(4);
  }

  /** Draws once on the next frame (while nothing plays). */
  paint(): void {
    this.dirty = true;
    if (!this.stopDraw) requestAnimationFrame(() => this.draw());
  }

  private zoom(chart: 'input' | 'store', how: string, anchor?: number): void {
    const canvas = this.charts[chart], w = this.width(canvas), l = this.limits(chart === 'store' ? this.medium.length() : this.medium.takeLength());
    const v = chart === 'store' ? this.storeView : this.takeView, at = anchor ?? (chart === 'store' ? Math.min(w, Math.max(0, (this.head() - v.start) / v.perPx)) : w);
    const next = how === 'fit' ? fit(l, w) : zoomAt(v, how === 'in' ? 0.5 : 2, at, l, w);
    this.want[chart] = how === 'fit' ? 0 : next.perPx;
    if (chart === 'store') this.storeView = next;
    else this.takeView = next;
    this.paint();
  }

  // --- the controls

  private pressed(name: string): boolean {
    return this.root.querySelector(`[data-rec-${name}]`)?.getAttribute('aria-pressed') === 'true';
  }

  private say(text: string): void {
    const out = this.root.querySelector('[data-rec-status]');
    if (out) out.textContent = text;
  }

  /** The buttons' states and the root's data (what a test or a host reads). */
  private update(): void {
    const has = this.medium.length() > 0, playing = this.transport.playing, r = this.root;
    const set = (name: string, pressed: boolean | null, disabled = false) => {
      const b = r.querySelector<HTMLButtonElement>(`[data-rec-${name}]`);
      if (!b) return;
      if (pressed !== null) b.setAttribute('aria-pressed', String(pressed));
      b.disabled = disabled;
    };
    set('record', this.recording);
    set('play', playing, !has && !playing);
    set('stop', null, !playing && !this.recording);
    set('download', null, !has);
    const play = r.querySelector('[data-rec-play]');
    if (play) {
      play.querySelector('[data-rec-play-text]')!.textContent = playing ? 'Pause' : 'Play';
      play.querySelector<HTMLElement>('[data-rec-icon-play]')!.hidden = playing;
      play.querySelector<HTMLElement>('[data-rec-icon-pause]')!.hidden = !playing;
    }
    r.querySelector<HTMLElement>('[data-rec-clear]')!.hidden = !has;
    r.querySelector<HTMLElement>('[data-rec-empty]')!.hidden = this.recording || this.medium.takeLength() > 0;
    r.dataset.recState = this.recording ? 'recording' : playing ? 'playing' : 'idle';
    r.dataset.recRegion = this.region ? `${this.region.start.toFixed(4)}-${this.region.end.toFixed(4)}` : '';
    r.dataset.recAttached = String(!!this.io);
    if (this.recording) this.say(playing ? 'Recording over the playback (overdub).' : 'Recording…');
    else if (playing) this.say('Playing.');
    this.paint();
  }

  private async load(file: File): Promise<void> {
    if (this.recording) return;
    this.stop();
    try {
      this.say(await this.medium.load(file));
      this.playhead = 0;
      this.mark = 0;
      this.region = null;
      this.storeView = { start: 0, perPx: 0 };
      this.want.store = 0;
    } catch (e) {
      this.say(`Could not read ${file.name}: ${(e as Error).message}`);
    }
    this.update();
  }

  private wire(): void {
    const r = this.root, on = (sel: string, type: string, f: (e: Event) => void) => r.querySelector(sel)?.addEventListener(type, f);
    on('[data-rec-record]', 'click', () => this.record());
    on('[data-rec-play]', 'click', () => (this.transport.playing ? this.pause() : this.play()));
    on('[data-rec-stop]', 'click', () => this.stop());
    for (const name of ['loop', 'reverse', 'positional']) on(`[data-rec-${name}]`, 'click', (e) => {
      const b = e.currentTarget as HTMLElement;
      b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
    });
    on('[data-rec-clear]', 'click', () => {
      this.stop();
      this.medium.clear();
      this.playhead = this.mark = 0;
      this.region = null;
      this.storeView = this.takeView = { start: 0, perPx: 0 };
      this.want = { input: -1, store: 0 };
      this.say('Cleared.');
      this.update();
    });
    on('[data-rec-download]', 'click', () => {
      const { blob, name } = this.medium.file(), a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    });
    const input = r.querySelector<HTMLInputElement>('[data-rec-input]')!;
    input.accept = this.medium.accept;
    on('[data-rec-file]', 'click', () => input.click());
    input.addEventListener('change', () => { const f = input.files?.[0]; input.value = ''; if (f) void this.load(f); });
    const drop = r.querySelector<HTMLElement>('[data-rec-chart="input"]')!;
    drop.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); drop.dataset.dropping = ''; } });
    drop.addEventListener('dragleave', () => delete drop.dataset.dropping);
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      delete drop.dataset.dropping;
      const f = e.dataTransfer?.files[0];
      if (f) void this.load(f);
    });
    for (const chart of ['input', 'store'] as const) {
      for (const b of r.querySelectorAll<HTMLElement>(`[data-rec-chart="${chart}"] [data-rec-zoom]`)) b.addEventListener('click', () => this.zoom(chart, b.dataset.recZoom!));
      this.gestures(chart);
    }
  }

  /** A chart's pointer: the wheel pans (with Ctrl or ⌘ it zooms at the pointer), a drag pans; on the store chart a
   * click sets the playhead and a drag on the ruler sets the loop region, which a double click on the ruler clears. */
  private gestures(chart: 'input' | 'store'): void {
    const canvas = this.charts[chart], gutter = this.medium.kind === 'midi' ? 34 : 0, ruler = chart === 'store' ? 18 : 0;
    const view = () => (chart === 'store' ? this.storeView : this.takeView);
    const setView = (v: TimeView) => {
      if (v.perPx !== view().perPx) this.want[chart] = v.perPx;
      if (chart === 'store') this.storeView = v;
      else this.takeView = v;
      this.paint();
    };
    const limits = () => this.limits(chart === 'store' ? this.medium.length() : this.medium.takeLength());
    const local = (e: PointerEvent | WheelEvent | MouseEvent) => { const b = canvas.getBoundingClientRect(); return { x: e.clientX - b.left - gutter, y: e.clientY - b.top }; };
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const { x } = local(e), w = this.width(canvas);
      if (e.ctrlKey || e.metaKey) return setView(zoomAt(view(), Math.exp(e.deltaY * 0.004), x, limits(), w));
      if (!e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX) && this.medium.scroll?.(chart, e.deltaY)) return this.paint();
      setView(clampView({ ...view(), start: view().start + (e.deltaX || e.deltaY) * view().perPx }, limits(), w));
    }, { passive: false });
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const start = local(e), v0 = view(), onRuler = start.y < ruler && chart === 'store';
      let moved = false, lastY = start.y;
      canvas.setPointerCapture(e.pointerId);
      const move = (m: PointerEvent) => {
        const p = local(m);
        if (Math.abs(p.x - start.x) + Math.abs(p.y - start.y) > 3) moved = true;
        if (!moved) return;
        if (onRuler) {
          const a = timeAt(v0, start.x), b = timeAt(v0, p.x), len = this.medium.length() / this.medium.unit;
          this.region = { start: Math.max(0, Math.min(a, b)), end: Math.min(len, Math.max(a, b)) };
          this.update();
        } else {
          setView(clampView({ ...v0, start: v0.start - (p.x - start.x) * v0.perPx }, limits(), this.width(canvas)));
          if (this.medium.scroll?.(chart, lastY - p.y)) this.paint();
          lastY = p.y;
        }
      };
      const up = (u: PointerEvent) => {
        canvas.removeEventListener('pointermove', move);
        canvas.removeEventListener('pointerup', up);
        canvas.removeEventListener('pointercancel', up);
        if (moved || chart !== 'store' || u.type === 'pointercancel') return;
        const t = Math.min(this.medium.length() / this.medium.unit, Math.max(0, timeAt(view(), local(u).x)));
        this.seek(t);
      };
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('pointerup', up);
      canvas.addEventListener('pointercancel', up);
    });
    if (chart === 'store') canvas.addEventListener('dblclick', (e) => {
      if (local(e).y >= ruler) return;
      this.region = null;
      this.update();
    });
  }

  /** Sets the playhead to `t` seconds; a playing transport goes on from there. */
  seek(t: number): void {
    const playing = this.transport.playing;
    if (playing) { this.medium.halt(this.now() / this.medium.unit); this.transport.stop(); }
    this.playhead = t;
    this.mark = t * this.medium.unit;
    if (playing) {
      const when = this.now() + 0.02 * this.medium.unit;
      if (this.transport.start(when, this.plan(), t * this.medium.unit, null)) this.step();
    }
    this.update();
  }

  /** Detaches and forgets its timers (the window or card went away). */
  destroy(): void {
    this.attach(null);
    this.resized.disconnect();
  }
}
