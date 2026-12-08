/** The analysis tools' cards. Offline, each tool reads the whole selected recording; live, the input reaches the main
 * thread through the package's graphInput rings, block by block as it plays, and the tool's streaming API takes the
 * blocks: the same calls an app makes with a microphone. VERIFIED: e2e/docs.ts runs each tool offline and live and
 * checks the chords of keys.wav (C, Am, F, G, with the chords card's fusion and simple chords) and the live detection's
 * progress bar, the key (C major, 8B), the nine notes of voice.wav, at least 16 taps
 * in groove.wav and its tempo (100 BPM within 1). */
import { audioRings, graphInput, graphOutput, RingBuffer } from 'defuss-audio-processors';
import { FRAMES, HOP, LOWEST_MIDI, NOTES, noteActivations, SAMPLE_RATE, SAMPLES, sliceActivation } from 'defuss-audio-processors/analysis/basic_pitch';
import { ChordGesture, rankAudio, rankNotes, type AudioRanking } from 'defuss-audio-processors/analysis/chords';
import { create as createFFT, type FFT } from 'defuss-audio-processors/analysis/fft';
import { detectKey, KeyDetector, type KeyChoice, type KeyProfile, type KeyResult, type ChromaEngine } from 'defuss-audio-processors/analysis/key_detect';
import { SungNotes, sungNotes, type SungNote } from 'defuss-audio-processors/analysis/sung_notes';
import { detectTaps, estimatePulse, measureRoom, TapDetector, type RoomProfile, type Tap } from 'defuss-audio-processors/analysis/tapping';
import { detectTempo, TempoDetector, type Tempo } from 'defuss-audio-processors/analysis/tempo_detect';
import { create as createResampler, resample, type Quality } from 'defuss-audio-processors/utilities/resampler';
import { mono, playing, RingReader, RATE, source, type Graph, type Input, type Session } from './audio.ts';
import { Card, morph, shadcn } from './card.ts';
import { heatmap, notes as drawNotes, series, spectrum, waveform } from 'defuss-audio-processors/ui/draw';

type Parts = Omit<Session, 'card' | 'mode' | 'graph'>;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const noteName = (m: number) => `${NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;

/** The live input on the main thread: it fills mono rings the card reads, and a recording also plays to the master
 * (the microphone does not: through speakers it would feed back). */
async function liveInput(g: Graph, input: Input, monitor = true): Promise<{ read(): Float32Array; stop(): void; tap: AnalyserNode }> {
  const src = await source(g, input);
  if (monitor && input !== 'mic') src.node.connect(g.master);
  const bridge = await graphInput(g.context, { channels: 1, frames: 65536 });
  src.node.connect(bridge.node);
  // the input's own analyser: the microphone is not played (no feedback), so the page's analyser never sees it
  // (reported 2026-12-07: the chords screen stayed empty on the microphone)
  const tap = new AnalyserNode(g.context, { fftSize: 2048 });
  src.node.connect(tap);
  const reader = new RingReader(bridge.rings);
  return { read: () => reader.read()[0]!.slice(), stop: () => src.stop(), tap };
}

/** The chord detection's progress over its ranking (requested 2026-12-07): offline the windows ranked so far, live
 * how much of the current window has been heard. VERIFIED: e2e/docs.ts reads the live bar. */
function progressMarkup(label: string, value: number, max: number): string {
  return `<div class="progress-field dap-progress"><div class="progress-header"><span class="progress-label">${esc(label)}</span></div><progress class="progress" data-progress value="${value}" max="${max}"></progress></div>`;
}

/** The band the chord ranking hears: Basic Pitch's 88 notes, A0 (27.5 Hz) to C8 (4186 Hz). */
const CHORD_BAND = [[27.5, 4186]] as const;

/** A ranking as a table with score bars. */
function rankingTable(choices: { chord: string; score: number }[], status?: string, minLevel?: number): string {
  if (!choices.length) return status === 'silence' && minLevel !== undefined ? `<p>No chord: the input stays below ${minLevel} dBFS.</p>` : '<p>No chord: silence or no pitch evidence.</p>';
  const top = Math.max(...choices.map((c) => Math.abs(c.score)), 1e-9);
  return `<table><thead><tr><th>#</th><th>chord</th><th>score</th><th></th></tr></thead><tbody>${choices.map((c, i) => `<tr><td>${i + 1}</td><td><b>${esc(c.chord)}</b></td><td>${c.score.toFixed(3)}</td><td><span class="dap-bar" style="width:${Math.max(4, (Math.abs(c.score) / top) * 100).toFixed(0)}px"></span></td></tr>`).join('')}</tbody></table>`;
}

/** A Hann-windowed magnitude spectrum in dB, `bins` log-spaced bands from 30 Hz to Nyquist, 0-1 for -100 to 0 dB. */
function bands(fft: FFT, frame: Float32Array, rate: number, bins: number, window: Float32Array): Float32Array {
  for (let i = 0; i < fft.size; i++) fft.time[i] = frame[i]! * window[i]!;
  const s = fft.forward(), out = new Float32Array(bins), n = fft.size;
  for (let b = 0; b < bins; b++) {
    const f0 = 30 * (rate / 2 / 30) ** (b / bins), f1 = 30 * (rate / 2 / 30) ** ((b + 1) / bins);
    let k0 = Math.max(1, Math.floor((f0 / rate) * n)), k1 = Math.min(n / 2 - 1, Math.ceil((f1 / rate) * n));
    if (k1 < k0) k1 = k0;
    let peak = 0;
    for (let k = k0; k <= k1; k++) peak = Math.max(peak, s[2 * k]! ** 2 + s[2 * k + 1]! ** 2);
    out[b] = Math.max(0, Math.min(1, (10 * Math.log10(peak / (n * n) + 1e-20) + 100) / 100));
  }
  return out;
}

/** A key ranking: the best key large with its Camelot code, the chroma as bars, the first five keys with score bars. */
function keyView(r: KeyResult, segments: string): string {
  const best = r.keys[0];
  if (!best) return '<p>No key: silence.</p>';
  const top = Math.max(...r.keys.slice(0, 5).map((k) => Math.abs(k.score)), 1e-9);
  const row = (k: KeyChoice, i: number) => `<tr><td>${i + 1}</td><td><b>${esc(k.key)}</b></td><td>${k.camelot}</td><td>${k.score.toFixed(3)}</td><td><span class="dap-bar" style="width:${Math.max(4, (Math.abs(k.score) / top) * 100).toFixed(0)}px"></span></td></tr>`;
  const chroma = r.chroma.map((v, i) => `<span class="badge" data-variant="outline" title="${v.toFixed(2)}">${NAMES[i]} <span class="dap-bar" style="width:${Math.max(2, v * 40).toFixed(0)}px"></span></span>`).join('');
  return `<p data-key="${esc(best.key)}" data-camelot="${best.camelot}"><b>${esc(best.key)} · ${best.camelot}</b> (${segments})</p><div class="dap-pills">${chroma}</div><table><thead><tr><th>#</th><th>key</th><th>Camelot</th><th>score</th><th></th></tr></thead><tbody>${r.keys.slice(0, 5).map(row).join('')}</tbody></table>`;
}

/** A tempo estimate: BPM, confidence, first beat and the tempi compared. */
function tempoView(t: Tempo): string {
  if (!t.bpm) return '<p>No tempo: silence, a constant or less than two beats.</p>';
  const rows = t.candidates.slice(0, 5).map((c, i) => `<tr><td>${i + 1}</td><td>${c.bpm.toFixed(2)}</td><td>${c.score.toFixed(2)}</td><td><span class="dap-bar" style="width:${Math.max(4, c.score * 100).toFixed(0)}px"></span></td></tr>`).join('');
  return `<p data-bpm="${t.bpm.toFixed(3)}"><b>${t.bpm.toFixed(2)} BPM</b> · confidence ${t.confidence.toFixed(2)} · first beat at ${(t.beatOffset * 1000).toFixed(1)} ms</p><table><thead><tr><th>#</th><th>BPM</th><th>score</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
}

const hann = (n: number) => Float32Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));

/** One second and a fifth of quiet pink-ish noise at -60 dBFS: the room tone a tap profile needs, synthesized. */
let room: Promise<RoomProfile> | null = null;
function roomProfile(): Promise<RoomProfile> {
  if (!room) {
    let s = 9, b = 0;
    const tone = Float32Array.from({ length: Math.round(1.2 * RATE) }, () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      b = 0.97 * b + 0.03 * (s / 2 ** 31 - 1);
      return 0.0035 * b + 0.0006 * (s / 2 ** 31 - 1);
    });
    room = measureRoom(tone, RATE);
  }
  return room;
}

export class ToolCard extends Card {
  readonly kind: string;

  constructor(el: HTMLElement) {
    super(el);
    this.kind = el.dataset.kind!;
    for (const input of el.querySelectorAll<HTMLElement>('[data-option]')) {
      const restart = () => { if (this.session) void this.toggle(this.session.mode as 'live' | 'offline', true); };
      (input.closest('.knob') ?? input).addEventListener(input.closest('.knob') ? 'knob-change' : 'change', (e) => {
        if ((e as CustomEvent).detail?.committed === false) return;
        restart();
      });
    }
  }

  private option(name: string): string {
    const input = this.el.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-option="${name}"]`);
    return input instanceof HTMLInputElement && input.type === 'checkbox' ? (input.checked ? '1' : '') : input?.value ?? '';
  }

  /** The key detector's options from the card's selects. */
  private keyOptions(): { profile: KeyProfile; chroma: ChromaEngine } {
    return { profile: this.option('profile') as KeyProfile, chroma: this.option('chroma') as ChromaEngine };
  }

  /** The tempo detector's options: the range select and the prior knob. */
  private tempoOptions(): { min: number; max: number; prior: number } {
    const [min, max] = this.option('range').split('-').map(Number) as [number, number];
    return { min, max, prior: Math.min(max, Math.max(min, Number(this.option('prior')))) };
  }

  private show(html: string): void {
    this.result.hidden = false;
    morph(this.result, html);
  }

  protected async offline(g: Graph): Promise<Parts> {
    const channels = await this.channels(g), x = mono(channels), duration = x.length / RATE;
    const player = this.kind === 'resampler' ? null : playing(g, channels, true);
    const t = () => (player ? ((g.context.currentTime - player.started) / duration) % 1 : 0);
    const t0 = performance.now();
    let draw: () => void = () => waveform(this.canvas, channels, t());
    switch (this.kind) {
      case 'fft': {
        const size = Number(this.option('size')), fft = await createFFT(size), win = hann(size), cols: Float32Array[] = [];
        const start = performance.now();
        for (let at = 0; at + size <= x.length; at += size / 2) cols.push(bands(fft, x.subarray(at, at + size), RATE, 160, win));
        const ms = performance.now() - start;
        g.rendered = { ms, frames: x.length };
        draw = () => heatmap(this.canvas, cols, 160, t());
        this.screenLabel.textContent = `offline · spectrogram, ${size}-point FFT, 30 Hz to 24 kHz (log)`;
        this.say(`${cols.length} transforms of ${size} points in ${ms.toFixed(1)} ms · ${((ms * 1000) / cols.length).toFixed(1)} µs each with windowing`);
        break;
      }
      case 'tapping': {
        const taps = await detectTaps(x, await roomProfile()), ms = performance.now() - t0;
        g.rendered = { ms, frames: x.length };
        const pulse = estimatePulse(taps.map((k) => k.time)), bpm = pulse.candidates[0]?.bpm;
        if (bpm) shadcn().tacho.value(this.el.querySelector('[data-tacho="bpm"]')!, bpm);
        const marks = taps.map((k) => k.time / duration);
        draw = () => waveform(this.canvas, channels, t(), marks);
        this.screenLabel.textContent = 'offline · detected taps (marks)';
        const tempi = pulse.candidates.slice(0, 3).map((c) => `${c.bpm.toFixed(1)}`).join(' or ');
        this.show(`<p>${taps.length} taps; pulse ${pulse.state}${tempi ? `: ${tempi} BPM` : ''}. The detector is tuned for finger taps on a table; on drums it hears kicks, snares and hats. Its room profile here is 1.2 s of synthesized room tone.</p><div class="dap-pills">${taps.slice(0, 24).map((k) => `<span class="badge" data-variant="outline">${k.time.toFixed(2)} s · v${k.velocity}</span>`).join('')}</div>`);
        this.say(`${duration.toFixed(1)} s analysed in ${ms.toFixed(1)} ms`);
        break;
      }
      case 'chords': {
        const engine = this.option('engine') as 'basic-pitch', win = Number(this.option('window')), minLevel = Number(this.option('level')), list: { at: number; ranking: AudioRanking }[] = [];
        const simple = this.option('simple') === '1', windows = Math.floor((duration - win * 0.5) / win) + 1;
        for (let at = 0; at + win * 0.5 <= duration; at += win) {
          // the bar, painted before each window is ranked
          this.show(progressMarkup(`Detecting chords: window ${list.length + 1} of ${windows}`, list.length, windows));
          await new Promise((r) => setTimeout(r, 0));
          const a = Math.round(at * RATE), b = Math.min(x.length, Math.round((at + win) * RATE));
          list.push({ at, ranking: await rankAudio({ sampleRate: RATE, channels: channels.map((c) => c.subarray(a, b)) }, { engine, minLevel, simple }) });
        }
        const ms = performance.now() - t0;
        g.rendered = { ms, frames: x.length };
        let shown = -1;
        draw = () => {
          const p = t();
          waveform(this.canvas, channels, p, list.map((l) => l.at / duration));
          const k = Math.min(list.length - 1, Math.floor((p * duration) / win));
          if (k === shown) return;
          shown = k;
          this.show(`<div class="dap-pills">${list.map((l, i) => `<span class="badge" data-variant="outline"${i === k ? ' data-current' : ''}>${esc(l.ranking.choices[0]?.chord ?? '-')}</span>`).join('')}</div>${rankingTable(list[k]?.ranking.choices ?? [], list[k] && 'status' in list[k]!.ranking ? list[k]!.ranking.status : undefined, minLevel)}`);
        };
        this.screenLabel.textContent = `offline · one ranking per ${win} s window`;
        this.say(`${list.length} windows ranked in ${ms.toFixed(0)} ms (${engine})`);
        break;
      }
      case 'basic_pitch': {
        // Full batches every 171 frames (the last one zero-padded), so frame t of the recording is column t.
        const r = await resample({ sampleRate: RATE, channels: [x] }, SAMPLE_RATE), step = (FRAMES - 1) * HOP;
        const y = new Float32Array(Math.ceil(Math.max(0, r.channels[0]!.length - SAMPLES) / step) * step + SAMPLES);
        y.set(r.channels[0]!);
        const cols: Float32Array[] = [];
        const start = performance.now();
        let batches = 0;
        for (let at = 0; at + SAMPLES <= y.length; at += step, batches++) {
          const act = await noteActivations(y.subarray(at, at + SAMPLES));
          for (let f = 0; f < FRAMES - 1; f++) cols.push(act.subarray(f * NOTES, (f + 1) * NOTES));
        }
        cols.length = Math.min(cols.length, Math.round(r.channels[0]!.length / HOP));
        const ms = performance.now() - start;
        g.rendered = { ms, frames: x.length };
        draw = () => {
          const p = t();
          heatmap(this.canvas, cols, NOTES, p, 15, 72);
          const col = cols[Math.min(cols.length - 1, Math.floor(p * cols.length))];
          if (col) this.screenLabel.textContent = `offline · note activations, C2 to A6 · now: ${[...col].map((v, i) => [v, i] as const).filter(([v]) => v > 0.4).map(([, i]) => noteName(LOWEST_MIDI + i)).join(' ') || '-'}`;
        };
        this.say(`${batches} batches of 2 s in ${ms.toFixed(0)} ms · ${(ms / Math.max(1, batches)).toFixed(1)} ms per batch`);
        break;
      }
      case 'sung_notes': {
        const result = await sungNotes(x, { sampleRate: RATE }), ms = performance.now() - t0;
        g.rendered = { ms, frames: x.length };
        const chord = result.notes.length ? rankNotes(result.notes.map((n) => n.midi), { bass: result.lowest }).choices : [];
        draw = () => {
          const p = t();
          drawNotes(this.canvas, result.notes, duration, 55, 76, p);
          const now = result.notes.find((n) => n.start <= p * duration && p * duration <= n.end + 0.05);
          if (now) shadcn().tacho.tune(this.el.querySelector('[data-tacho="tuner"]')!, 440 * 2 ** ((now.midi + now.cents / 100 - 69) / 12));
        };
        this.screenLabel.textContent = 'offline · the stable notes found';
        this.show(`<p>${result.notes.length} notes: ${result.notes.map((n) => noteName(n.midi)).join(' ')}. As one chord's notes, rankNotes reads:</p>${rankingTable(chord)}`);
        this.say(`${duration.toFixed(1)} s analysed in ${ms.toFixed(1)} ms`);
        break;
      }
      case 'key': {
        const result = await detectKey({ sampleRate: RATE, channels }, this.keyOptions()), ms = performance.now() - t0;
        g.rendered = { ms, frames: x.length };
        this.show(keyView(result, `${duration.toFixed(1)} s`));
        this.screenLabel.textContent = 'offline · the recording; the key of the whole of it below';
        this.say(`${duration.toFixed(1)} s ranked in ${ms.toFixed(1)} ms`);
        break;
      }
      case 'tempo': {
        const tempo = await detectTempo({ sampleRate: RATE, channels }, this.tempoOptions()), ms = performance.now() - t0;
        g.rendered = { ms, frames: x.length };
        if (tempo.bpm) shadcn().tacho.value(this.el.querySelector('[data-tacho="bpm"]')!, tempo.bpm);
        const marks: number[] = [];
        if (tempo.bpm) for (let b = tempo.beatOffset; b < duration; b += 60 / tempo.bpm) if (b >= 0) marks.push(b / duration);
        draw = () => waveform(this.canvas, channels, t(), marks);
        this.show(tempoView(tempo));
        this.screenLabel.textContent = 'offline · the beats found (marks)';
        this.say(`${duration.toFixed(1)} s analysed in ${ms.toFixed(1)} ms`);
        break;
      }
      case 'resampler': {
        const rate = Number(this.option('rate')), quality = this.option('quality') as Quality;
        const out = await resample({ sampleRate: RATE, channels }, rate, { quality }), ms = performance.now() - t0;
        g.rendered = { ms, frames: x.length };
        // Heard at the page's rate, converted back by this module: a buffer at `rate` would be converted up by the
        // browser's own interpolation, which lets the images of the conversion through (reported 2026-12-05).
        const back = await resample({ sampleRate: rate, channels: out.channels }, RATE, { quality: 'high' });
        const p2 = playing(g, back.channels, true);
        draw = () => spectrum(this.canvas, g.analyser);
        this.screenLabel.textContent = `offline · spectrum of the recording at ${rate / 1000} kHz`;
        this.say(`${channels[0]!.length} → ${out.channels[0]!.length} frames per channel in ${ms.toFixed(1)} ms (${quality})`);
        return { stop: () => p2.stop(), tick: draw };
      }
    }
    return { stop: () => player?.stop(), tick: draw };
  }

  protected async live(g: Graph): Promise<Parts> {
    const input = await liveInput(g, this.input(), this.kind !== 'resampler'), stops = [() => input.stop()];
    let tick: () => void;
    switch (this.kind) {
      case 'fft': {
        const size = Number(this.option('size')), fft = await createFFT(size), win = hann(size), buf = new Float32Array(size), cols: Float32Array[] = [];
        let fill = 0, spent = 0, count = 0;
        tick = () => {
          const block = input.read();
          for (let i = 0; i < block.length; i++) {
            buf[fill++] = block[i]!;
            if (fill === size) {
              const t0 = performance.now();
              cols.push(bands(fft, buf, RATE, 160, win));
              spent += performance.now() - t0;
              count++;
              buf.copyWithin(0, size / 2);
              fill = size / 2;
            }
          }
          while (cols.length > 240) cols.shift();
          heatmap(this.canvas, cols, 160, null);
          if (count) this.say(`Live: ${count} transforms of ${size} points, ${((spent * 1000) / count).toFixed(1)} µs each with windowing`);
        };
        this.screenLabel.textContent = `live · spectrogram, ${size}-point FFT on the main thread`;
        break;
      }
      case 'tapping': {
        const detector = await TapDetector.open(await roomProfile()), taps: Tap[] = [], tacho = this.el.querySelector('[data-tacho="bpm"]')!;
        let total = 0;
        const flashes: { frame: number }[] = [];
        tick = () => {
          const block = input.read();
          total += block.length;
          if (block.length) for (const tap of detector.push(block)) { taps.push(tap); flashes.push({ frame: tap.frame }); }
          while (taps.length > 32) taps.shift();
          const pulse = estimatePulse(taps.map((k) => k.time));
          if (pulse.candidates[0]) shadcn().tacho.value(tacho, pulse.candidates[0].bpm);
          const window = 3 * RATE, marks = flashes.filter((f) => f.frame > total - window).map((f) => 1 - (total - f.frame) / window);
          series(this.canvas, [], 0, 1, null);
          const { width: w, height: h } = this.canvas, c = this.canvas.getContext('2d')!;
          for (const m of marks) { c.fillStyle = 'oklch(0.72 0.24 340)'; c.fillRect(m * w - 2, 0, 4, h); }
          this.say(`Live: ${flashes.length} taps${pulse.candidates[0] ? ` · ${pulse.candidates[0].bpm.toFixed(1)} BPM (${pulse.state})` : ''}`);
        };
        stops.push(() => void detector.finish());
        this.screenLabel.textContent = 'live · taps of the last 3 s (newest at the right)';
        break;
      }
      case 'chords': {
        const engine = this.option('engine') as 'basic-pitch', win = Number(this.option('window')), simple = this.option('simple') === '1';
        let gesture: ChordGesture | null = null, opening: Promise<ChordGesture> | null = null, pushed = 0, history: string[] = [];
        const pending: Float32Array[] = [];
        let stopped = false;
        const minLevel = Number(this.option('level'));
        const open = () => (opening = ChordGesture.open({ sampleRate: RATE, engine, minLevel, simple }).then((g2) => { gesture = g2; opening = null; return g2; }));
        open();
        tick = () => {
          pending.push(input.read());
          spectrum(this.canvas, input.tap, CHORD_BAND);
          if (!gesture || stopped) return;
          for (const b of pending.splice(0)) { gesture.push(b); pushed += b.length; }
          const bar = this.result.querySelector<HTMLProgressElement>('[data-progress]');
          if (bar) bar.value = Math.min(pushed / RATE, win);
          else this.show(progressMarkup(`Detecting chords: listening to the first ${win} s`, 0, win));
          if (pushed >= win * RATE) {
            const ranking = gesture.finish();
            gesture = null;
            pushed = 0;
            history = [...history.slice(-11), ranking.choices[0]?.chord ?? '-'];
            this.show(progressMarkup(`Detecting chords: listening to the next ${win} s`, 0, win)
              + `<div class="dap-pills">${history.map((c, i) => `<span class="badge" data-variant="outline"${i === history.length - 1 ? ' data-current' : ''}>${esc(c)}</span>`).join('')}</div>${rankingTable(ranking.choices, 'status' in ranking ? ranking.status : undefined, minLevel)}`);
            if (!opening) open();
          }
        };
        stops.push(() => { stopped = true; if (gesture) gesture.finish(); else void opening?.then((g2) => g2.finish()); });
        this.screenLabel.textContent = `live · a ranking every ${win} s`;
        break;
      }
      case 'basic_pitch': {
        const resampler = await createResampler('fast'), cols: Float32Array[] = [], keep = new Float32Array(RATE);
        let since = 0, busy = false;
        tick = () => {
          const block = input.read();
          if (block.length >= keep.length) keep.set(block.subarray(block.length - keep.length));
          else { keep.copyWithin(0, block.length); keep.set(block, keep.length - block.length); }
          since += block.length;
          if (since >= RATE / 8 && !busy) {
            since = 0;
            busy = true;
            const slice = resampler.resample({ sampleRate: RATE, channels: [keep.subarray(keep.length / 2)] }, SAMPLE_RATE).channels[0]!;
            void sliceActivation(slice).then((act) => { cols.push(act.map((v) => Math.min(1, v * 2.5))); while (cols.length > 160) cols.shift(); busy = false; });
          }
          heatmap(this.canvas, cols, NOTES, null, 15, 72);
          const last = cols.at(-1);
          if (last) this.say(`Live: ${[...last].map((v, i) => [v, i] as const).filter(([v]) => v > 0.25).map(([, i]) => noteName(LOWEST_MIDI + i)).join(' ') || '-'}`);
        };
        this.screenLabel.textContent = 'live · slice activations of the last 0.5 s, C2 to A6, 8 per second';
        break;
      }
      case 'sung_notes': {
        const acc = await SungNotes.open({ sampleRate: RATE }), tuner = this.el.querySelector('[data-tacho="tuner"]')!;
        let time = 0, shown = '';
        tick = () => {
          const block = input.read();
          time += block.length / RATE;
          if (block.length) acc.push(block);
          const { notes } = acc.current(), recent = notes.filter((n: SungNote) => n.end > time - 8);
          drawNotes(this.canvas, recent.map((n) => ({ ...n, start: n.start - (time - 8), end: n.end - (time - 8) })), 8, 48, 84, null);
          const last = notes.at(-1);
          if (last) shadcn().tacho.tune(tuner, 440 * 2 ** ((last.midi + last.cents / 100 - 69) / 12));
          const key = notes.map((n) => n.midi).join(',');
          if (key !== shown && notes.length) {
            shown = key;
            const ranking = rankNotes(notes.slice(-6).map((n) => n.midi), { bass: Math.min(...notes.slice(-6).map((n) => n.midi)) });
            this.show(`<p>Notes: ${notes.slice(-12).map((n) => noteName(n.midi)).join(' ')}</p>${rankingTable(ranking.choices)}`);
          }
        };
        stops.push(() => void acc.finish());
        this.screenLabel.textContent = 'live · stable notes of the last 8 s';
        break;
      }
      case 'key': {
        const detector = await KeyDetector.open({ sampleRate: RATE, ...this.keyOptions() });
        let pushed = 0, shown = 0, spent = 0, open = true;
        g.meters.push(() => ({ ms: spent, frames: pushed }));
        tick = () => {
          const block = input.read();
          if (block.length && open) { const t0 = performance.now(); detector.push(block); spent += performance.now() - t0; pushed += block.length; }
          spectrum(this.canvas, input.tap);
          // The ranking moves only when a 0.53 s segment completes: read it every half second once one has.
          if (open && pushed >= 0.6 * RATE && pushed - shown >= RATE / 2) {
            shown = pushed;
            this.show(keyView(detector.result(), `${(pushed / RATE).toFixed(1)} s so far`));
            this.say(`Live: ${(pushed / RATE).toFixed(1)} s pushed, ${spent.toFixed(0)} ms in the detector`);
          }
        };
        stops.push(() => { open = false; detector.finish(); });
        this.screenLabel.textContent = 'live · the key of everything heard so far';
        break;
      }
      case 'tempo': {
        const detector = await TempoDetector.open({ sampleRate: RATE, ...this.tempoOptions() }), tacho = this.el.querySelector('[data-tacho="bpm"]')!;
        let pushed = 0, shown = 0, drawn = 0, open = true, last = new Float32Array(0);
        tick = () => {
          const block = input.read();
          if (block.length && open) { detector.push(block); pushed += block.length; }
          // The onset envelope of the last 6 s, 100 frames per second. envelope() copies the whole store, which grows
          // with the session, so it is read four times a second of audio, not on every animation frame.
          if (open && pushed - drawn >= RATE / 4) {
            drawn = pushed;
            const onset = detector.envelope().onset;
            last = onset.slice(Math.max(0, onset.length - 600));
          }
          let peak = 1e-9;
          for (const v of last) peak = Math.max(peak, v);
          series(this.canvas, [last.map((v) => v / peak)], 0, 1, null, ['onset envelope']);
          // Fewer than two beats give no tempo: estimate every half second once 2 s have arrived.
          if (open && pushed >= 2 * RATE && pushed - shown >= RATE / 2) {
            shown = pushed;
            const tempo = detector.result();
            if (tempo.bpm) shadcn().tacho.value(tacho, tempo.bpm);
            this.show(tempoView(tempo));
            this.say(`Live: ${(pushed / RATE).toFixed(1)} s heard${tempo.bpm ? ` · ${tempo.bpm.toFixed(1)} BPM` : ''}`);
          }
        };
        stops.push(() => { open = false; detector.finish(); });
        this.screenLabel.textContent = 'live · the onset envelope of the last 6 s';
        break;
      }
      case 'resampler': {
        // Streams by overlap: each 0.2 s chunk is converted to `rate` and back to the page's rate with one chunk of
        // context on either side, and the middle third of the result goes into one ring that a graph output plays,
        // so chunk edges never reach the output and the browser converts no rate (reported 2026-12-05: separate
        // buffers at `rate` stepped at every edge and let images through). Every listed rate holds 0.2 s in whole
        // samples, so the thirds line up. The output starts with two chunks queued: one is the margin for the
        // animation frames that deliver the chunks late.
        const rate = Number(this.option('rate')), quality = this.option('quality') as Quality;
        const conv = await createResampler(quality), up = await createResampler('high');
        const chunk = Math.round(0.2 * RATE), ring: Float32Array[] = [];
        const rings = audioRings(1, 8 * chunk), queue = new RingBuffer(rings[0]!, Float32Array);
        const player = await graphOutput(g.context, { rings, prefill: chunk + 1 });
        player.node.connect(g.master);
        stops.push(() => player.node.disconnect());
        let pending = new Float32Array(0);
        tick = () => {
          const block = input.read();
          const merged = new Float32Array(pending.length + block.length);
          merged.set(pending);
          merged.set(block, pending.length);
          pending = merged;
          while (pending.length >= chunk) {
            ring.push(pending.slice(0, chunk));
            pending = pending.slice(chunk);
            if (ring.length < 3) continue;
            while (ring.length > 3) ring.shift();
            const joined = new Float32Array(3 * chunk);
            ring.forEach((c, k) => joined.set(c, k * chunk));
            const y = conv.resample({ sampleRate: RATE, channels: [joined] }, rate);
            queue.push(up.resample(y, RATE).channels[0]!.subarray(chunk, 2 * chunk));
          }
          spectrum(this.canvas, g.analyser);
        };
        this.screenLabel.textContent = `live · in at ${rate / 1000} kHz (0.6 s behind)`;
        break;
      }
      default:
        throw new Error(`${this.kind}: no live mode`);
    }
    if (this.kind !== 'resampler') this.say('Live: listening…');
    return { tick, stop: () => stops.forEach((f) => f()) };
  }
}

