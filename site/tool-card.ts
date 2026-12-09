/** The analysis tools' cards. Offline, each tool reads the whole selected recording; live, the input reaches the main
 * thread through the package's graphInput rings, block by block as it plays, and the tool's streaming API takes the
 * blocks: the same calls an app makes with a microphone. VERIFIED: e2e/docs.ts runs each tool offline and live and
 * checks the chords of keys.wav (C, Am, F, G, with the chords card's fusion and simple chords) and the live detection's
 * progress bar, the key (C major, 8B), the nine notes of voice.wav, at least 16 taps
 * in groove.wav and its tempo (100 BPM within 1). */
import { audioRings, graphInput, graphOutput, RingBuffer } from 'defuss-audio-processors';
import { FRAMES, HOP, LOWEST_MIDI, NOTES, noteActivations, SAMPLE_RATE, SAMPLES } from 'defuss-audio-processors/analysis/basic_pitch';
import { rankAudio, rankNotes, type AudioRanking } from 'defuss-audio-processors/analysis/chords';
import { create as createFFT } from 'defuss-audio-processors/analysis/fft';
import { detectKey } from 'defuss-audio-processors/analysis/key_detect';
import { sungNotes } from 'defuss-audio-processors/analysis/sung_notes';
import { detectTaps, estimatePulse } from 'defuss-audio-processors/analysis/tapping';
import { detectTempo } from 'defuss-audio-processors/analysis/tempo_detect';
import { create as createResampler, resample, type Quality } from 'defuss-audio-processors/utilities/resampler';
import { mono, playing, RingReader, RATE, source, type Graph, type Input, type Session } from './audio.ts';
import { Card, shadcn } from './card.ts';
import { bands, esc, hann, keyOptions, keyView, noteName, option, progressMarkup, rankingTable, roomProfile, show, tempoOptions, tempoView } from 'defuss-audio-processors/ui/analysis/live';
import { VIEWS } from 'defuss-audio-processors/ui/views';
import { heatmap, notes as drawNotes, spectrum, waveform } from 'defuss-audio-processors/ui/draw';

type Parts = Omit<Session, 'card' | 'mode' | 'graph'>;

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
    return option(this.el, name);
  }

  private keyOptions() { return keyOptions(this.el); }

  private tempoOptions() { return tempoOptions(this.el); }

  private show(html: string): void {
    show(this.result, html);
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
        this.screenLabel.textContent = `offline: spectrogram, ${size}-point FFT, 30 Hz to 24 kHz (log)`;
        this.say(`${cols.length} transforms of ${size} points in ${ms.toFixed(1)} ms, ${((ms * 1000) / cols.length).toFixed(1)} µs each with windowing`);
        break;
      }
      case 'tapping': {
        const taps = await detectTaps(x, await roomProfile(RATE)), ms = performance.now() - t0;
        g.rendered = { ms, frames: x.length };
        const pulse = estimatePulse(taps.map((k) => k.time)), bpm = pulse.candidates[0]?.bpm;
        if (bpm) shadcn().tacho.value(this.el.querySelector('[data-tacho="bpm"]')!, bpm);
        const marks = taps.map((k) => k.time / duration);
        draw = () => waveform(this.canvas, channels, t(), marks);
        this.screenLabel.textContent = 'offline: detected taps (marks)';
        const tempi = pulse.candidates.slice(0, 3).map((c) => `${c.bpm.toFixed(1)}`).join(' or ');
        this.show(`<p>${taps.length} taps; pulse ${pulse.state}${tempi ? `: ${tempi} BPM` : ''}. The detector is tuned for finger taps on a table; on drums it hears kicks, snares and hats. Its room profile here is 1.2 s of synthesized room tone.</p><div class="dap-pills">${taps.slice(0, 24).map((k) => `<span class="badge" data-variant="outline">${k.time.toFixed(2)} s, v${k.velocity}</span>`).join('')}</div>`);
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
        this.screenLabel.textContent = `offline: one ranking per ${win} s window`;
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
          if (col) this.screenLabel.textContent = `offline: note activations, C2 to A6; now: ${[...col].map((v, i) => [v, i] as const).filter(([v]) => v > 0.4).map(([, i]) => noteName(LOWEST_MIDI + i)).join(' ') || '-'}`;
        };
        this.say(`${batches} batches of 2 s in ${ms.toFixed(0)} ms, ${(ms / Math.max(1, batches)).toFixed(1)} ms per batch`);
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
        this.screenLabel.textContent = 'offline: the stable notes found';
        this.show(`<p>${result.notes.length} notes: ${result.notes.map((n) => noteName(n.midi)).join(' ')}. As one chord's notes, rankNotes reads:</p>${rankingTable(chord)}`);
        this.say(`${duration.toFixed(1)} s analysed in ${ms.toFixed(1)} ms`);
        break;
      }
      case 'key': {
        const result = await detectKey({ sampleRate: RATE, channels }, this.keyOptions()), ms = performance.now() - t0;
        g.rendered = { ms, frames: x.length };
        this.show(keyView(result, `${duration.toFixed(1)} s`));
        this.screenLabel.textContent = 'offline: the recording; the key of the whole of it below';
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
        this.screenLabel.textContent = 'offline: the beats found (marks)';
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
        this.screenLabel.textContent = `offline: spectrum of the recording at ${rate / 1000} kHz`;
        this.say(`${channels[0]!.length} → ${out.channels[0]!.length} frames per channel in ${ms.toFixed(1)} ms (${quality})`);
        return { stop: () => p2.stop(), tick: draw };
      }
    }
    return { stop: () => player?.stop(), tick: draw };
  }

  protected async live(g: Graph): Promise<Parts> {
    const input = await liveInput(g, this.input(), this.kind !== 'resampler'), stops = [() => input.stop()];
    let tick: () => void;
    // an analysis tool runs as its view file runs it, as a patch node's does (src/ui/analysis/live.ts)
    const file = this.kind === 'resampler' ? null : await VIEWS[this.path]?.();
    if (file?.live) {
      const run = await file.live({
        rate: RATE, read: input.read, tap: input.tap, root: this.el, canvas: this.canvas, result: this.result,
        say: (text) => this.say(text), label: (text) => { this.screenLabel.textContent = text; }, load: (read) => void g.meters.push(read),
      });
      stops.push(() => run.stop());
      this.say('Live: listening…');
      return { tick: () => run.tick(), stop: () => stops.forEach((f) => f()) };
    }
    switch (this.kind) {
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
        this.screenLabel.textContent = `live: in at ${rate / 1000} kHz (0.6 s behind)`;
        break;
      }
      default:
        throw new Error(`${this.kind}: no live mode`);
    }
    return { tick, stop: () => stops.forEach((f) => f()) };
  }
}

