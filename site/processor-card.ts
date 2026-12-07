/** A processor's card: its knobs set the parameters, Live runs it in an AudioWorklet between rings (control changes go
 * through its control ring), Render renders the selected recording through a fresh instance and plays the result.
 * How the output is heard depends on the card's kind (site/catalog.ts): audio plays, a modulator's output is the
 * input's gain, a meter's readings move tachos while the input plays. Whatever plays a module's output reaches the
 * master through site/routing.ts, which owns the on/off and match loudness switches and the measured live delay, so a
 * card builds its paths and the switches behave the same on every card. VERIFIED: e2e/docs.ts runs every processor
 * card offline and live in Chromium and fails when one stays silent. */
import { clipperLatency } from 'defuss-audio-processors/effects/clipper';
import { bindCardTempo } from './tempo.ts';
import { graphInput, graphOutput, type ParamEvent, type Processor } from 'defuss-audio-processors';
import { pitchShifterLatency } from 'defuss-audio-processors/effects/pitch_shifter';
import { encodeWav, meter, mono, playing, recording, RingReader, RATE, source, type Graph, type RecordingName, type Session, type Source } from './audio.ts';
import { bindModes, filterParams, moduleParams, processorAt, liveDistortion, liveLegato, liveMatch, liveOversampling, offlineDistortion, offlineLegato, offlineMatch, offlineOversampling, type DemoHost } from './demos.ts';
import { Card, rmsDb, shadcn } from './card.ts';
import { loudnessLine, routeLive, routeOffline, type LiveRoute } from './routing.ts';
import { series, spectrum } from './draw.ts';
import { affectedBands } from './bands.ts';
import { draw as drawResponse, drawLevels, measure } from './response.ts';
import { compressorCurve } from './curves.ts';
import { drawTransfer, measureTransfer } from './transfer.ts';
import { bindSteps, bindXY } from './pads.ts';
import { bindPoints } from './points.ts';
import { tapeSpeed, transientHit, shaperCurve } from './previews.ts';
import { OSCILLATORS, pulseAt, pulsed } from './pulse.ts';
import { db, dbResonance, eqQ, eqResonance, hzNote, noteHz, resonanceDb, undb } from './units.ts';

type Parts = Omit<Session, 'card' | 'mode' | 'graph'>;
const SVF_TYPES = ['lowpass', 'highpass', 'bandpass', 'notch', 'allpass', 'peaking', 'lowshelf', 'highshelf'];
/** Vital's filters with a response view; the phaser filter's cutoff is a MIDI note, the others' in Hz. The distortion
 * card's filter (svf_filter around the module) has the same view. */
const VITAL_FILTERS = new Set(['svf_filter', 'ladder_filter', 'diode_filter', 'dirty_filter', 'sallen_key_filter', 'phaser_filter', 'comb_filter'].map((m) => `filters/${m}`));
const FILTER_VIEWS = new Set([...VITAL_FILTERS, 'effects/distortion']);
/** parametric_eq's band types (src/effects/parametric_eq.ts) as the envelope view's; off draws as an unused bell. */
const PEQ_TYPES = ['peaking', 'peaking', 'lowshelf', 'highshelf', 'highpass', 'lowpass', 'notch', 'bandpass'];
const DEQ_TYPES = ['peaking', 'lowshelf', 'highshelf'];
const cut = (type: string) => type === 'lowpass' || type === 'highpass';
const shelf = (type: string) => type === 'lowshelf' || type === 'highshelf';

/** Stereo pairs side by side in one node, the first node on channels 0 and 1, the next on 2 and 3: the input and the
 * key of a keyed card, for one ring bridge, so the two stay aligned to the frame. A mono node (the microphone) fills
 * both channels of its pair. */
function pairs(ctx: BaseAudioContext, nodes: AudioNode[]): AudioNode {
  const merge = new ChannelMergerNode(ctx, { numberOfInputs: 2 * nodes.length });
  nodes.forEach((node, k) => {
    const stereo = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
    const split = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
    node.connect(stereo).connect(split);
    split.connect(merge, 0, 2 * k);
    split.connect(merge, 1, 2 * k + 1);
  });
  return merge;
}

/** Stereo channels of `n` frames from a recording: looped when shorter, cut when longer (a key beside the input). */
/** The mixer card's slots 1 to 4 (requested 2026-12-07): the song and the groove, the voice for a mono slot, and a
 * phase trap, the groove with its right channel inverted, whose low end (L + R) / 2 cancels. */
const MIX_SLOTS: { recording: RecordingName; invertRight?: boolean }[] = [{ recording: 'song' }, { recording: 'groove' }, { recording: 'voice' }, { recording: 'groove', invertRight: true }];

/** Low-band level in dB: RMS below about 200 Hz (a one-pole lowpass). */
function lowDb(x: ArrayLike<number>): number {
  const a = 1 - Math.exp((-2 * Math.PI * 200) / RATE);
  let y = 0, e = 0;
  for (let i = 0; i < x.length; i++) { y += a * (x[i]! - y); e += y * y; }
  return 10 * Math.log10(e / Math.max(1, x.length) + 1e-20);
}

const fit = (channels: readonly Float32Array[], n: number) =>
  [0, 1].map((k) => { const c = channels[Math.min(k, channels.length - 1)]!; return Float32Array.from({ length: n }, (_, i) => c[i % c.length]!); });

/** Offline event patterns for the modules that wait for events: a note every 1.2 s (0.3 s for trigger_random); the tape
 * stop stops at 1 s and starts 1.5 s later, every 4 s; the stutter repeats from the groove's second beat (0.6 s at
 * 100 BPM) for 1.8 s, every two bars. Live, their switches do it. */
/** The interpolator's Render pattern: the card's value, then values around it, one a second, so each glide shows
 * (33: 33, 79, 10, 50, 33, ...); a value of 0 steps between 0 and 80, 10 and 50 instead. */
function valueSteps(value: number, seconds: number): ParamEvent[] {
  const v = value || 33, steps = [value, 2.4 * v, 0.3 * v, 1.5 * v];
  return Array.from({ length: Math.floor(seconds) }, (_, k) => ({ frame: k * RATE, param: 'value', value: steps[k % steps.length]! }));
}

/** The interpolator's out drawn beside the value fed in, one range for both, with a margin. */
function drawValues(inCanvas: HTMLCanvasElement | null, outCanvas: HTMLCanvasElement, ins: ArrayLike<number>, outs: ArrayLike<number>, position: number | null): void {
  let lo = Infinity, hi = -Infinity;
  for (const line of [ins, outs]) for (let i = 0; i < line.length; i++) { lo = Math.min(lo, line[i]!); hi = Math.max(hi, line[i]!); }
  const pad = Math.max(1, (hi - lo) * 0.1);
  if (inCanvas) series(inCanvas, [ins], lo - pad, hi + pad, position, ['in']);
  series(outCanvas, [outs], lo - pad, hi + pad, position, ['out']);
}

function pattern(name: string, seconds: number): ParamEvent[] {
  const events: ParamEvent[] = [];
  const at = (t: number, param: string, value: number) => events.push({ frame: Math.round(t * RATE), param, value });
  if (name === 'tape_stop' || name === 'stutter') {
    const [param, first, length, every] = name === 'tape_stop' ? ['stop', 1, 1.5, 4] as const : ['active', 0.6, 1.8, 4.8] as const;
    for (let t = first; t + length < seconds; t += every) { at(t, param, 1); at(t + length, param, 0); }
    return events;
  }
  const melody = [60, 67, 64, 72, 65, 69, 62, 67];
  for (let k = 0, t = 0.05; t < seconds; k++, t += name === 'trigger_random' ? 0.3 : 1.2) {
    switch (name) {
      case 'envelope': at(t, 'gate', 1); at(t + 0.6, 'gate', 0); break;
      case 'synth_lfo': if (k === 0) at(t, 'gate', 1); break;
      case 'random_lfo': case 'trigger_random': at(t, 'noteOn', 1); break;
      case 'portamento_slope': at(t, 'source', melody[(k + 7) % 8]!); at(t, 'target', melody[k % 8]!); at(t, 'noteOn', 1); break;
    }
  }
  return events.sort((a, b) => a.frame - b.frame);
}

export class ProcessorCard extends Card {
  readonly kind: string;
  private processor: Processor | null = null;
  private control: ((name: string, value: number) => void) | null = null;
  private rerender = 0;

  constructor(el: HTMLElement) {
    super(el);
    this.kind = el.dataset.kind!;
    for (const input of el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-param]')) {
      const knob = input.closest('.knob');
      // a card's own control (data-site), such as the crossover's band levels, never reaches the module
      const changed = () => (input.closest('[data-site]') ? this.bands?.() : this.changed(input.dataset.param!, this.value(input)));
      if (knob) knob.addEventListener('knob-change', changed);
      else input.addEventListener(input.type === 'checkbox' || input.tagName === 'SELECT' ? 'change' : 'input', changed);
    }
    for (const button of el.querySelectorAll<HTMLButtonElement>('[data-event]')) {
      const send = (value: number) => this.send(button.dataset.event!, value);
      if (button.hasAttribute('data-hold')) {
        const up = () => { if (button.getAttribute('aria-pressed') === 'true') { button.setAttribute('aria-pressed', 'false'); send(0); } };
        button.setAttribute('aria-pressed', 'false');
        button.addEventListener('pointerdown', (e) => { try { button.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer */ } button.setAttribute('aria-pressed', 'true'); send(Number(button.dataset.value)); });
        button.addEventListener('pointerup', up);
        button.addEventListener('pointercancel', up);
        button.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { button.setAttribute('aria-pressed', 'true'); send(1); } });
        button.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') up(); });
      } else button.addEventListener('click', () => send(Number(button.dataset.value)));
    }
    for (const env of el.querySelectorAll<HTMLElement>('.envelope:not([data-readonly])'))
      env.addEventListener('envelope-change', (e) => { const d = (e as CustomEvent).detail; if (d.handle !== null) this.fromEnvelope(d.params, env, String(d.handle)); });
    // The EQs edit one group at a time: the tabs (or a band's handle) show that group's controls.
    const tabs = [...el.querySelectorAll<HTMLButtonElement>('[data-band-select] .toggle')];
    for (const t of tabs) t.addEventListener('click', () => this.selectGroup(t.value));
    if (tabs[0]) this.selectGroup(tabs[0].value);
    // the step grid and the vowel pad set their knobs; the step knobs hide behind the grid
    if (el.querySelector('[data-steps]')) {
      this.pads = bindSteps(el, (name, v) => this.setKnob(name, v));
      for (const f of el.querySelectorAll<HTMLElement>('fieldset[data-group="Steps"]')) f.hidden = true;
    }
    if (el.querySelector('[data-xy]')) this.pads = bindXY(el, (name, v) => this.setKnob(name, v));
    if (el.querySelector('[data-points]')) this.pads = bindPoints(el);
    // the page's tempo: the bpm knob follows the bottom bar's Tempo, and the beat pickers convert note lengths
    bindCardTempo(el, this.path.split('/')[1]!, (name, v) => this.setKnob(name, v));
    for (const t of el.querySelectorAll<HTMLButtonElement>('[data-band-picker] .toggle'))
      t.addEventListener('click', () => { for (const o of el.querySelectorAll('[data-band-picker] .toggle')) o.setAttribute('aria-pressed', String(o === t)); this.bands?.(); });
    this.syncEnvelope();
    if (this.path === 'effects/distortion') bindModes(el);
    // Controls a module reads for one value of another parameter only (catalog WHEN) show while that value is set.
    const conditional = [...el.querySelectorAll<HTMLElement>('[data-when]')];
    const showConditional = () => {
      const p = this.params();
      for (const c of conditional) { const [name, value] = c.dataset.when!.split('='); c.hidden = p[name!] !== Number(value); }
    };
    if (conditional.length) for (const input of el.querySelectorAll('[data-param]')) input.addEventListener('change', showConditional);
    showConditional();
    // The chain pickers of the demos and the key picker restart a running session with the new choice.
    for (const select of el.querySelectorAll<HTMLSelectElement>('[data-chain], [data-shaper], [data-card-key]'))
      select.addEventListener('change', () => { if (this.session) void this.toggle(this.session.mode as 'live' | 'offline', true); });
  }

  private bands: (() => void) | null = null;
  private measuring = 0;
  private pads: ((params: Record<string, number>) => void) | null = null;

  /** Moves a knob to `v`; the knob's change event updates the processor and the views. */
  private setKnob(name: string, v: unknown): void {
    const input = this.el.querySelector<HTMLInputElement>(`[data-param="${name}"]`);
    if (!input || typeof v !== 'number' || !Number.isFinite(v)) return;
    const knob = input.closest('.knob');
    if (knob) shadcn().knob.value(knob, v);
  }

  /** Shows the group titled `title` of a card with tabs and hides the other tabs' groups; groups without a tab stay. */
  private selectGroup(title: string): void {
    const tabs = [...this.el.querySelectorAll('[data-band-select] .toggle')], titles = new Set(tabs.map((t) => t.getAttribute('value')));
    for (const t of tabs) t.setAttribute('aria-pressed', String(t.getAttribute('value') === title));
    for (const f of this.el.querySelectorAll<HTMLElement>('fieldset[data-group]')) if (titles.has(f.dataset.group!)) f.hidden = f.dataset.group !== title;
  }

  /** Draws the card's measured views once the parameters rest for 60 ms, and only the latest request: the module's own
   * response under a view whose curve, the browser's biquads, differs from it (site/response.ts), and a waveshaper's
   * transfer curve (site/transfer.ts). */
  private measureResponse(tries = 20): void {
    const view = this.el.querySelector<HTMLElement>('[data-measured-response]'), transfer = this.el.querySelector<SVGSVGElement>('svg.dap-transfer');
    const shape = this.el.querySelector<HTMLCanvasElement>('canvas[data-shape]');
    if (!view && !transfer && !shape) return;
    clearTimeout(this.measuring);
    this.measuring = setTimeout(async () => {
      if (view && !view.querySelector('.envelope-svg')) { if (tries > 0) this.measureResponse(tries - 1); return; }
      const ticket = this.measuring, module = await this.module(), p = this.params();
      if (view) {
        // the distortion card's view is its filter's, svf_filter at the filter knobs
        const response = this.path === 'effects/distortion' ? await measure(await processorAt('filters/svf_filter'), filterParams(p), RATE) : await measure(module, p, RATE);
        if (ticket === this.measuring) drawResponse(view, response);
      }
      if (transfer) {
        const curve = await measureTransfer(module, this.path === 'effects/distortion' ? moduleParams(p) : p, RATE);
        if (ticket === this.measuring) drawTransfer(transfer, curve);
      }
      if (shape) {
        if (this.path === 'effects/tape_stop') {
          const speed = await tapeSpeed(module, p, RATE);
          if (ticket === this.measuring) series(shape, [speed], 0, 1, null, ['tape speed']);
        } else if (this.path === 'effects/volume_shaper') {
          const gain = await shaperCurve(module, p, RATE);
          if (ticket === this.measuring) series(shape, [gain], 0, 1, null, ['gain']);
        } else if (this.kind === 'steps') {
          // the values of the first two seconds, between the range's ends
          const [values] = await module.render({ sampleRate: RATE, frames: 2 * RATE, params: p });
          const lo = Math.min(p.from!, p.to!), hi = Math.max(p.from!, p.to!), pad = Math.max(0.5, (hi - lo) * 0.08);
          if (ticket === this.measuring) series(shape, [values!.filter((_, i) => i % 24 === 0)], lo - pad, hi + pad, null, ['value']);
        } else if (this.path === 'effects/transient_shaper') {
          const [x, y] = await transientHit(module, p, RATE);
          if (ticket === this.measuring) series(shape, [x, y], -48, Math.max(0, ...y), null, ['input', 'output']);
        } else {
          // an LFO's first two seconds after its note starts, every 24th sample drawn
          const start = this.path === 'modulators/synth_lfo' ? 'gate' : 'noteOn';
          const out = await module.render({ sampleRate: RATE, frames: 2 * RATE, params: p, events: [{ frame: 0, param: start, value: 1 }] });
          const lines = out.map((c) => c.filter((_, i) => i % 24 === 0));
          if (ticket === this.measuring) series(shape, lines, Math.min(0, ...lines.map((l) => Math.min(...l))), Math.max(1, ...lines.map((l) => Math.max(...l))), null, ['left', 'right']);
        }
      }
    }, 60) as unknown as number;
  }

  /** The key of a keyed or follower card: the recording its key picker names. */
  private key(): RecordingName {
    return (this.el.querySelector<HTMLSelectElement>('[data-card-key]')?.value ?? 'groove') as RecordingName;
  }

  private value(input: HTMLInputElement | HTMLSelectElement): number {
    return input instanceof HTMLInputElement && input.type === 'checkbox' ? Number(input.checked) : Number(input.value);
  }

  /** The parameter values the controls show now. */
  params(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const input of this.el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-param]'))
      if (!input.closest('[data-capacity], [data-site]')) out[input.dataset.param!] = this.value(input);
    return out;
  }

  /** The capacity knob's seconds; none (the module's own choice) without the knob or at 0. */
  private capacity(): number | undefined {
    const input = this.el.querySelector<HTMLInputElement>('[data-capacity] input');
    return input && Number(input.value) > 0 ? Number(input.value) : undefined;
  }

  private async module(): Promise<Processor> {
    if (this.processor) return this.processor;
    const specifier = `defuss-audio-processors/${this.path}`;
    const m = (await import(/* @vite-ignore */ specifier)) as Record<string, unknown>;
    const found = Object.values(m).find((v) => (v as Processor)?.spec && typeof (v as Processor).render === 'function') as Processor | undefined;
    if (!found) throw new Error(`${this.path}: no processor`);
    return (this.processor = found);
  }

  private changed(name: string, value: number): void {
    this.syncEnvelope();
    if (this.session?.mode === 'live') this.control?.(name, value);
    if (this.session?.mode === 'offline') {
      // Render again once the knob rests, and only while this card's render still plays: a timer that fired after
      // another card started took over that card's session (e2e, 2026-12-05).
      clearTimeout(this.rerender);
      this.rerender = setTimeout(() => { if (this.session?.mode === 'offline') void this.toggle('offline'); }, 250) as unknown as number;
    }
  }

  private send(name: string, value: number): void {
    const env = this.el.querySelector('.envelope:not([data-readonly])');
    if (env && name === 'gate') {
      if (value) shadcn().envelope.noteOn(env);
      else shadcn().envelope.noteOff(env);
    }
    if (this.session?.mode === 'live') this.control?.(name, value);
    else if (value) this.say('Start Live to send events; Render plays a pattern of them.');
  }

  /** Draws the parameters into the card's envelope views, when it has some. */
  private syncEnvelope(): void {
    const p = this.params(), env = shadcn()?.envelope;
    this.pads?.(p);
    if (!env) return;
    const el = (suffix = '') => this.el.querySelector<HTMLElement>(`#env-${this.path.replace('/', '-')}${suffix}`);
    if (FILTER_VIEWS.has(this.path)) {
      const hz = this.path === 'filters/phaser_filter' ? noteHz(p.cutoff!) : p.cutoff;
      env.params(el()!, { bands: [{ id: 'f', label: 'Cutoff', type: 'lowpass', frequency: hz, Q: resonanceDb(p.resonance!), slope: 12 }] });
      // the distortion's filter, while its position is off, still takes its settings but sits dimmed
      this.el.querySelector('[data-filter-view]')?.toggleAttribute('data-off', p.filterOrder === 0);
    }
    switch (this.path) {
      case 'modulators/interpolator':
        // one glide: attack is the time, its bend the curve; the rest of the ADSR stays flat at the target
        env.params(el()!, { attack: Math.max(1e-4, p.time!), decay: 0, sustain: 1, release: 0, attackCurve: p.curve });
        break;
      case 'modulators/envelope': {
        const c = (x: number) => Math.max(-1, Math.min(1, x / 10));
        env.params(el()!, { delay: p.delay, attack: p.attack, hold: p.hold, decay: p.decay, sustain: p.sustain, release: p.release, attackCurve: c(p.attackPower!), decayCurve: c(-p.decayPower!), releaseCurve: c(-p.releasePower!) });
        break;
      }
      case 'filters/trapezoidal_svf': {
        const type = SVF_TYPES[p.mode!]!;
        env.params(el()!, { bands: [{ id: 'f', type, frequency: p.cutoff, Q: cut(type) ? db(p.q!) : p.q, gain: p.gain }] });
        break;
      }
      case 'effects/equalizer':
        env.params(el()!, { bands: [
          { id: 'low', label: 'Low', type: p.lowMode ? 'highpass' : 'lowshelf', frequency: noteHz(p.lowCutoff!), gain: p.lowGain, Q: p.lowMode ? db(eqQ(p.lowResonance!)) : eqQ(p.lowResonance!) },
          { id: 'band', label: 'Band', type: p.bandMode ? 'notch' : 'peaking', frequency: noteHz(p.bandCutoff!), gain: p.bandGain, Q: eqQ(p.bandResonance!) },
          { id: 'high', label: 'High', type: p.highMode ? 'lowpass' : 'highshelf', frequency: noteHz(p.highCutoff!), gain: p.highGain, Q: p.highMode ? db(eqQ(p.highResonance!)) : eqQ(p.highResonance!) },
        ] });
        break;
      case 'effects/parametric_eq':
        env.params(el()!, { bands: Array.from({ length: 8 }, (_, k) => {
          const b = `b${k + 1}`, type = PEQ_TYPES[p[`${b}Type`]!]!, q = p[`${b}Q`]!;
          return { id: b, label: `Band ${k + 1}`, type, frequency: p[`${b}Frequency`], gain: p[`${b}Gain`], Q: cut(type) ? db(q) : q, slope: 12 * (p[`${b}Slope`]! + 1), on: p[`${b}Type`]! > 0 };
        }) });
        break;
      case 'effects/dynamic_eq': case 'effects/sidechain_eq': {
        const type = DEQ_TYPES[p.type!]!;
        // solid: the band at its static gain; dashed: with its whole range applied, the most the dynamics move it
        env.params(el()!, { bands: [{ id: 'eq', label: 'Static', type, frequency: p.frequency, gain: p.gain, Q: p.q },
          { id: 'dyn', label: 'Dynamic', type, frequency: p.frequency, gain: p.gain! + p.range!, Q: p.q }] });
        break;
      }
      case 'effects/reverb':
        env.params(el()!, { bands: [
          { id: 'preLow', label: 'Low cut', type: 'highpass', frequency: noteHz(p.preLowCutoff!), Q: 0, slope: 12 },
          { id: 'preHigh', label: 'High cut', type: 'lowpass', frequency: noteHz(p.preHighCutoff!), Q: 0, slope: 12 },
          { id: 'low', label: 'Low damping', type: 'lowshelf', frequency: noteHz(p.lowCutoff!), gain: p.lowGain },
          { id: 'high', label: 'High damping', type: 'highshelf', frequency: noteHz(p.highCutoff!), gain: p.highGain },
        ] });
        break;
      case 'effects/multiband_compressor': {
        for (const b of ['low', 'band', 'high']) {
          const r = p[`${b}UpperRatio`]!;
          env.params(el(`-${b}`)!, { threshold: p[`${b}UpperThreshold`], ratio: r >= 0.99 ? 100 : 1 / (1 - r), makeup: p[`${b}Gain`], knee: 0 });
          // the band's whole curve, the lower threshold and ratio included, under the upper handles
          const s = { up: p[`${b}UpperThreshold`]!, rUp: r, low: p[`${b}LowerThreshold`]!, rLow: p[`${b}LowerRatio`]!, gain: p[`${b}Gain`]! };
          drawLevels(el(`-${b}`)!, (L) => compressorCurve(L, s));
        }
        // the captions name the bands' ranges; the high crossover applied is at least an octave above the low one
        const low = p.lowCrossover ?? 120, high = Math.max(p.highCrossover ?? 2500, 2 * low);
        const hz = (f: number) => (f >= 1000 ? `${+(f / 1000).toFixed(2)} kHz` : `${Math.round(f)} Hz`);
        const ranges: Record<string, string> = { low: `below ${hz(low)}`, band: `${hz(low)} to ${hz(high)}`, high: `above ${hz(high)}` };
        for (const [b, text] of Object.entries(ranges)) {
          const range = this.el.querySelector(`#env-${this.path.replace('/', '-')}-${b}`)?.closest('figure')?.querySelector('[data-range-text]');
          if (range) range.textContent = text;
        }
        break;
      }
      case 'effects/sidechain_compressor':
        env.params(el()!, { threshold: p.threshold, ratio: p.ratio, knee: p.knee, makeup: p.makeup, attack: p.attack, release: p.release });
        break;
      case 'effects/limiter': {
        // the input gain moves the curve: out = min(in + gain, ceiling), a threshold of ceiling - gain plus a makeup of gain
        const gain = p.gain ?? 0;
        env.params(el()!, { threshold: p.ceiling! - gain, ratio: 100, knee: 0, makeup: gain, release: Math.min(1, p.release!) });
        break;
      }
    }
    this.measureResponse();
  }

  /** A handle of one of the card's envelope views moved: the knobs follow, and through them the processor. */
  private fromEnvelope(params: Record<string, unknown>, view: HTMLElement, handle: string): void {
    const set = (name: string, v: unknown) => this.setKnob(name, v);
    const bands = (params.bands ?? []) as { id: string; frequency: number; gain?: number; Q?: number; type: string }[];
    if (FILTER_VIEWS.has(this.path) && bands[0]) {
      set('cutoff', this.path === 'filters/phaser_filter' ? hzNote(bands[0].frequency) : bands[0].frequency);
      if (bands[0].Q !== undefined) set('resonance', dbResonance(bands[0].Q));
    }
    switch (this.path) {
      case 'modulators/interpolator':
        set('time', params.attack);
        if (typeof params.attackCurve === 'number') set('curve', params.attackCurve);
        break;
      case 'modulators/envelope':
        for (const k of ['delay', 'attack', 'hold', 'decay', 'sustain', 'release']) set(k, params[k]);
        if (typeof params.attackCurve === 'number') set('attackPower', 10 * params.attackCurve);
        if (typeof params.decayCurve === 'number') set('decayPower', -10 * params.decayCurve);
        if (typeof params.releaseCurve === 'number') set('releasePower', -10 * params.releaseCurve);
        break;
      case 'filters/trapezoidal_svf': {
        const b = bands[0];
        if (!b) break;
        set('cutoff', b.frequency);
        set('gain', b.gain);
        if (b.Q !== undefined) set('q', cut(b.type) ? undb(b.Q) : b.Q);
        break;
      }
      case 'effects/equalizer': {
        for (const b of bands) {
          set(`${b.id}Cutoff`, hzNote(b.frequency));
          if (b.type !== 'highpass' && b.type !== 'lowpass' && b.type !== 'notch') set(`${b.id}Gain`, b.gain);
          if (b.Q !== undefined && !shelf(b.type)) set(`${b.id}Resonance`, eqResonance(cut(b.type) ? undb(b.Q) : b.Q));
        }
        // the handle names its band and what moved ("high.gain")
        const tab = ({ low: 'Low', band: 'Mid', high: 'High' } as Record<string, string>)[handle.split('.')[0]!];
        if (tab) this.selectGroup(tab);
        break;
      }
      case 'effects/parametric_eq': {
        for (const b of bands) {
          set(`${b.id}Frequency`, b.frequency);
          if (b.type === 'peaking' || shelf(b.type)) set(`${b.id}Gain`, b.gain);
          if (b.Q !== undefined && !shelf(b.type)) set(`${b.id}Q`, cut(b.type) ? undb(b.Q) : b.Q);
        }
        const k = /^b([1-8])/.exec(handle)?.[1];
        if (k) this.selectGroup(`Band ${k}`);
        break;
      }
      case 'effects/dynamic_eq': case 'effects/sidechain_eq': {
        // the static handle moves frequency, gain and Q; the dynamic one the range (its gain less the static gain),
        // and frequency and Q, which both curves share
        const id = handle.split('.')[0], b = bands.find((x) => x.id === id);
        if (!b) break;
        set('frequency', b.frequency);
        if (id === 'dyn') set('range', b.gain! - this.params().gain!);
        else set('gain', b.gain);
        if (b.type === 'peaking') set('q', b.Q);
        this.selectGroup(id === 'dyn' ? 'Dynamics' : 'Band');
        break;
      }
      case 'effects/reverb':
        for (const b of bands) {
          if (b.id === 'preLow') set('preLowCutoff', hzNote(b.frequency));
          if (b.id === 'preHigh') set('preHighCutoff', hzNote(b.frequency));
          if (b.id === 'low' || b.id === 'high') { set(`${b.id}Cutoff`, hzNote(b.frequency)); set(`${b.id}Gain`, b.gain); }
        }
        break;
      case 'effects/multiband_compressor': {
        const b = /-(low|band|high)$/.exec(view.id)?.[1];
        if (!b) break;
        set(`${b}UpperThreshold`, params.threshold);
        if (typeof params.ratio === 'number') set(`${b}UpperRatio`, params.ratio >= 100 ? 1 : 1 - 1 / params.ratio);
        break;
      }
      case 'effects/sidechain_compressor':
        for (const k of ['threshold', 'ratio', 'knee', 'makeup', 'attack', 'release']) set(k, params[k]);
        break;
      case 'effects/limiter':
        if (typeof params.threshold === 'number') set('ceiling', params.threshold + (this.params().gain ?? 0));
        break;
    }
  }

  protected override generates(): boolean {
    return this.kind === 'generator' || this.kind === 'pitch' || this.kind === 'events' || this.kind === 'value' || this.kind === 'steps' || this.kind === 'mix';
  }

  /** The card as a chain demo sees it (site/demos.ts). */
  private host(processor: Processor): DemoHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const card = this;
    return {
      el: this.el, canvas: this.canvas, screenLabel: this.screenLabel, result: this.result, processor,
      params: () => this.params(), input: () => this.input(), channels: (g) => this.channels(g),
      say: (text, error) => this.say(text, error), offer: (c, r, e) => this.offer(c, r, e),
      restart: () => { if (this.session) void this.toggle(this.session.mode as 'live' | 'offline', true); },
      get control() { return card.control; },
      set control(f) { card.control = f; },
    };
  }

  private band(): string {
    return this.el.querySelector('[data-band-picker] [aria-pressed="true"]')?.getAttribute('value') ?? 'both';
  }

  /** The crossover card's gain for its output channel k (0 and 1 the low band, 2 and 3 the high band): 0 when the
   * picker leaves the band out, else the band's level knob. */
  private bandGain(k: number): number {
    const b = this.band(), low = k < 2;
    if (b !== 'both' && (b === 'low') !== low) return 0;
    return 10 ** (Number(this.el.querySelector<HTMLInputElement>(`[data-param="${low ? 'lowLevel' : 'highLevel'}"]`)?.value ?? 0) / 20);
  }

  protected async live(g: Graph): Promise<Parts> {
    const processor = await this.module(), { spec } = processor, kind = this.kind, ctx = g.context;
    if (kind === 'match') return liveMatch(this.host(processor), g);
    if (kind === 'events') return liveLegato(this.host(processor), g);
    if (spec.name === 'distortion') return liveDistortion(this.host(processor), g);
    if (spec.name === 'upsampler') return liveOversampling(this.host(processor), g);
    const params = this.params(), inputs = spec.inputs ?? 2;
    const stops: (() => void)[] = [];
    // The result area holds the last render's loudness line, which says nothing about a live run.
    this.result.hidden = true;
    let src: Source | null = null;
    // The input: the card's recording or the microphone.
    if ((inputs > 0 && kind !== 'value' && kind !== 'mix') || kind === 'modulator' || kind === 'meter') src = await source(g, this.input());
    if (src) stops.push(() => src!.stop());
    // A keyed card's module hears the input and its key; a follower hears only the key and gains the input.
    const key = kind === 'keyed' || kind === 'follower' ? await source(g, this.key()) : null;
    if (key) stops.push(() => key.stop());
    const sample = spec.name === 'sample_source' && this.input() !== 'mic' ? await recording(this.input() as RecordingName) : undefined;
    const bridge = inputs > 0 ? await graphInput(ctx, { channels: inputs, frames: 16384 }) : null;
    if (bridge && kind === 'keyed') pairs(ctx, [src!.node, key!.node]).connect(bridge.node);
    else if (bridge && key) key.node.connect(bridge.node);
    else if (bridge && src) src.node.connect(bridge.node);
    else if (bridge && kind === 'mix') {
      // the mixer's slots: each recording plays once, split into its slot's channel pair
      const merge = new ChannelMergerNode(ctx, { numberOfInputs: inputs }), heard = new Map<RecordingName, Source>();
      for (const [k, slot] of MIX_SLOTS.entries()) {
        let s = heard.get(slot.recording);
        if (!s) { const played = s = await source(g, slot.recording); heard.set(slot.recording, s); stops.push(() => played.stop()); }
        const stereo = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
        const split = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
        s.node.connect(stereo).connect(split);
        split.connect(merge, 0, 2 * k);
        if (slot.invertRight) { const invert = new GainNode(ctx, { gain: -1 }); split.connect(invert, 1); invert.connect(merge, 0, 2 * k + 1); }
        else split.connect(merge, 1, 2 * k + 1);
      }
      merge.connect(bridge.node);
    } else if (bridge) {
      // the interpolator's input, silence: its value parameter drives it on the card
      const silence = new ConstantSourceNode(ctx, { offset: 0 });
      silence.connect(bridge.node);
      silence.start();
      stops.push(() => silence.stop());
    }
    const live = await processor.live(ctx, { channels: 2, params, capacity: this.capacity(), input: bridge?.rings, frames: 16384, sample });
    meter(g, live);
    this.control = (name, value) => { if (!live.control.set(name, value)) this.say('Control ring full', true); };
    stops.push(() => { this.control = null; });
    const inputTap = new AnalyserNode(ctx, { fftSize: 2048 });
    if (src) src.node.connect(inputTap);
    let readings: RingReader | null = null, tick: (() => void) | undefined, route: LiveRoute | null = null;
    const outTap = new Float32Array(2048), inTap = new Float32Array(2048);
    // The level-change tacho reads the module's own output, before the switches: with the match on, what is heard
    // has the input's loudness by design.
    const level = this.el.querySelector('[data-tacho="change"]'), moduleTap = level ? new AnalyserNode(ctx, { fftSize: 2048 }) : null;
    const screen = () => {
      spectrum(this.canvas, g.analyser, affectedBands(this.path, this.params()));
      if (level && moduleTap) {
        moduleTap.getFloatTimeDomainData(outTap);
        inputTap.getFloatTimeDomainData(inTap);
        const inDb = rmsDb(inTap, inTap.length, inTap.length);
        if (inDb > -70) shadcn().tacho.value(level, Math.max(-24, Math.min(12, rmsDb(outTap, outTap.length, outTap.length) - inDb)));
      }
    };
    switch (kind) {
      case 'effect': case 'keyed': case 'generator': case 'mix': {
        tick = screen;
        this.screenLabel.textContent = 'out';
        if (!src || !bridge) route = await routeLive(g, this.el, { dry: null, wet: live.output });
        else if (spec.name === 'delay_line') {
          // A delay line outputs only the delayed signal; the dry signal beside it is the glue code that makes an echo.
          const echo = new GainNode(ctx);
          (await graphOutput(ctx, { rings: live.output })).node.connect(echo);
          src.node.connect(echo);
          route = await routeLive(g, this.el, { dry: src.node, wet: echo });
          this.screenLabel.textContent = 'live · the dry input plus the delay line\'s output';
        } else if (moduleTap) {
          const out = await graphOutput(ctx, { rings: live.output });
          out.node.connect(moduleTap);
          route = await routeLive(g, this.el, { dry: src.node, wet: out.node, held: () => bridge.frames - out.frames });
        } else route = await routeLive(g, this.el, { dry: src.node, wet: live.output, from: bridge });
        break;
      }
      case 'split': {
        const out = await graphOutput(ctx, { rings: live.output });
        const split = new ChannelSplitterNode(ctx, { numberOfOutputs: 4 }), merge = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
        const gains = [0, 1, 2, 3].map(() => new GainNode(ctx));
        out.node.connect(split);
        gains.forEach((gn, k) => { split.connect(gn, k); gn.connect(merge, 0, k % 2); });
        route = await routeLive(g, this.el, { dry: src!.node, wet: merge, held: () => bridge!.frames - out.frames });
        this.bands = () => gains.forEach((gn, k) => gn.gain.setTargetAtTime(this.bandGain(k), ctx.currentTime, 0.01));
        this.bands();
        stops.push(() => { this.bands = null; });
        tick = screen;
        this.screenLabel.textContent = 'live · the band you pick, after the crossover';
        break;
      }
      case 'modulator': case 'follower': {
        const out = await graphOutput(ctx, { rings: live.output });
        const vca = new GainNode(ctx, { gain: 0 });
        src!.node.connect(vca);
        out.node.connect(vca.gain);
        route = await routeLive(g, this.el, { dry: src!.node, wet: vca });
        const scope = new AnalyserNode(ctx, { fftSize: 2048 });
        out.node.connect(scope);
        const history: number[] = [], buf = new Float32Array(2048);
        tick = () => {
          scope.getFloatTimeDomainData(buf);
          history.push(buf[buf.length - 1]!);
          if (history.length > 600) history.shift();
          series(this.canvas, [history], 0, 1, null, ['output']);
        };
        this.screenLabel.textContent = kind === 'follower' ? `live · the follower on the ${this.key()} (0 to 1): the input's gain` : 'live · the modulator output (0 to 1), which is the input\'s gain';
        break;
      }
      case 'steps': {
        // the values as MIDI notes played by a triangle wave, as the interpolator's card does; the screen plots the
        // last 4 s between the range's ends
        const out = await graphOutput(ctx, { rings: live.output });
        const osc = new OscillatorNode(ctx, { type: 'triangle', frequency: noteHz(60) });
        const toCents = new GainNode(ctx, { gain: 100 }), offset = new ConstantSourceNode(ctx, { offset: -6000 });
        out.node.connect(toCents).connect(osc.detune);
        offset.connect(osc.detune);
        const tone = new GainNode(ctx, { gain: 0.25 }), scope = new AnalyserNode(ctx, { fftSize: 256 });
        osc.connect(tone);
        out.node.connect(scope);
        route = await routeLive(g, this.el, { dry: null, wet: tone });
        osc.start();
        offset.start();
        const outs: number[] = [], buf = new Float32Array(256);
        tick = () => {
          scope.getFloatTimeDomainData(buf);
          outs.push(buf[buf.length - 1]!);
          if (outs.length > 240) outs.shift();
          const p = this.params(), lo = Math.min(p.from!, p.to!), hi = Math.max(p.from!, p.to!), pad = Math.max(0.5, (hi - lo) * 0.08);
          series(this.canvas, [Float32Array.from(outs)], lo - pad, hi + pad, null, ['value']);
        };
        this.screenLabel.textContent = 'live · out as a MIDI note (triangle wave)';
        break;
      }
      case 'value': {
        // out as a MIDI note played by a triangle wave, so the glide is heard; both screens plot the last 4 s
        const out = await graphOutput(ctx, { rings: live.output });
        const osc = new OscillatorNode(ctx, { type: 'triangle', frequency: noteHz(60) });
        const toCents = new GainNode(ctx, { gain: 100 }), offset = new ConstantSourceNode(ctx, { offset: -6000 });
        out.node.connect(toCents).connect(osc.detune);
        offset.connect(osc.detune);
        const tone = new GainNode(ctx, { gain: 0.25 }), scope = new AnalyserNode(ctx, { fftSize: 256 });
        osc.connect(tone);
        out.node.connect(scope);
        route = await routeLive(g, this.el, { dry: null, wet: tone });
        osc.start();
        offset.start();
        const ins: number[] = [], outs: number[] = [], buf = new Float32Array(256), before = this.el.querySelector<HTMLCanvasElement>('[data-before] canvas');
        tick = () => {
          scope.getFloatTimeDomainData(buf);
          ins.push(this.params().value!);
          outs.push(buf[buf.length - 1]!);
          if (ins.length > 240) { ins.shift(); outs.shift(); }
          drawValues(before, this.canvas, ins, outs, null);
        };
        this.screenLabel.textContent = 'live · out as a MIDI note (triangle wave)';
        break;
      }
      case 'pitch': {
        const out = await graphOutput(ctx, { rings: live.output });
        const osc = new OscillatorNode(ctx, { type: 'triangle', frequency: noteHz(60) });
        const toCents = new GainNode(ctx, { gain: 100 }), offset = new ConstantSourceNode(ctx, { offset: -6000 });
        out.node.connect(toCents).connect(osc.detune);
        offset.connect(osc.detune);
        const tone = new GainNode(ctx, { gain: 0.25 });
        osc.connect(tone);
        route = await routeLive(g, this.el, { dry: null, wet: tone });
        osc.start();
        offset.start();
        tick = screen;
        this.screenLabel.textContent = 'live · a triangle oscillator follows the glide; press Note on';
        break;
      }
      case 'meter': {
        if (this.input() !== 'mic') src!.node.connect(g.master);
        readings = new RingReader(live.output);
        tick = () => {
          const r = readings!.read();
          if (r[0]!.length) this.reading(r.map((c) => c[c.length - 1]!));
          spectrum(this.canvas, g.analyser);
        };
        this.screenLabel.textContent = 'live · in; its readings move the meters';
        break;
      }
    }
    // Modulators that wait for gate or note-on events play Render's pattern live as well, so they are heard at once;
    // the event buttons still work, and the switch stops the pattern (the envelope was silent until Gate was pressed).
    // VERIFIED: e2e/docs.ts runs every modulator live without pressing a button and requires sound at the master.
    const auto = kind === 'modulator' || kind === 'pitch' ? pattern(spec.name, 3600) : [];
    const autoSwitch = this.el.querySelector<HTMLInputElement>('[data-auto]');
    if (auto.length) {
      const start = ctx.currentTime, inner = tick;
      let next = 0;
      const off = () => { if (!autoSwitch?.checked && spec.params.some((p) => p.name === 'gate')) live.control.set('gate', 0); };
      autoSwitch?.addEventListener('change', off);
      stops.push(() => autoSwitch?.removeEventListener('change', off));
      tick = () => {
        const frame = (ctx.currentTime - start) * RATE;
        for (; next < auto.length && auto[next]!.frame <= frame; next++)
          if (autoSwitch?.checked !== false) live.control.set(auto[next]!.param, auto[next]!.value);
        inner?.();
      };
    }
    // The oscillators' pulsed pattern (site/pulse.ts) follows the knobs as it plays; switched off, the steady tone.
    if (OSCILLATORS.has(spec.name)) {
      const start = ctx.currentTime, inner = tick;
      // what was last sent: a knob turned mid-step sends its own value (processor-card's changed), so a change of
      // the knobs sends the pattern's values again, as a change of step or gate does
      let sent = '';
      const steady = () => {
        const p = this.params();
        live.control.set('note', p.note!);
        live.control.set('level', p.level!);
        sent = '';
      };
      autoSwitch?.addEventListener('change', steady);
      stops.push(() => autoSwitch?.removeEventListener('change', steady));
      tick = () => {
        if (autoSwitch?.checked !== false) {
          const p = this.params(), at = pulseAt({ note: p.note!, level: p.level! }, ctx.currentTime - start);
          const now = `${at.note} ${at.level} ${p.note} ${p.level}`;
          if (now !== sent) {
            live.control.set('note', at.note);
            live.control.set('level', at.level);
            sent = now;
          }
        }
        inner?.();
      };
    }
    this.say(`Live at ${ctx.sampleRate / 1000} kHz in an AudioWorklet · ${this.input()}`);
    if (route) {
      const r = route, inner = tick;
      stops.push(() => r.stop());
      tick = () => { r.tick(); inner?.(); };
    }
    return { tick, stop: () => stops.forEach((f) => f()), delay: route ? () => route!.delay() : undefined };
  }

  /** Shows one frame of a meter's outputs on its tachos. */
  private reading(v: number[]): void {
    const t = (key: string) => this.el.querySelector(`[data-tacho="${key}"]`);
    const stat = (key: string, text: string) => { const el = this.el.querySelector(`[data-stat="${key}"]`); if (el) el.textContent = text; };
    const lufs = (x: number) => (x <= -119 ? '-' : `${x.toFixed(1)}`);
    switch (this.path) {
      case 'utilities/peak_meter':
        shadcn().tacho.value(t('peakL')!, Math.max(-60, db(v[0]!)));
        shadcn().tacho.value(t('peakR')!, Math.max(-60, db(v[1]!)));
        for (const [key, rms, held] of [['peakL', v[2]!, v[4]!], ['peakR', v[3]!, v[5]!]] as const) {
          const caption = t(key)?.querySelector('.tacho-caption');
          if (caption) caption.textContent = `RMS ${db(rms).toFixed(1)} · held ${db(held).toFixed(1)} dB`;
        }
        break;
      case 'analysis/loudness_meter':
        shadcn().tacho.value(t('momentary')!, Math.max(-60, v[0]!));
        shadcn().tacho.value(t('shortTerm')!, Math.max(-60, v[1]!));
        stat('integrated', `${lufs(v[2]!)} LUFS`);
        stat('range', `${v[3]!.toFixed(1)} LU`);
        stat('truePeak', `${lufs(v[4]!)} dBTP`);
        stat('maxMomentary', `${lufs(v[5]!)} LUFS`);
        break;
      case 'analysis/correlation_meter':
        shadcn().tacho.value(t('correlation')!, v[0]!);
        stat('correlation', v[0]!.toFixed(2));
        stat('balance', `${v[1]!.toFixed(1)} dB`);
        stat('sideMid', `${v[2]!.toFixed(1)} dB`);
        break;
      case 'analysis/yin': {
        const tuner = t('tuner')!;
        shadcn().tacho.tune(tuner, v[1]! >= 0.5 && v[0]! > 0 ? v[0]! : null);
        const caption = tuner.querySelector('.tacho-caption');
        if (caption && v[1]! >= 0.5 && v[0]! > 0) caption.textContent = `${v[0]!.toFixed(1)} Hz · confidence ${v[1]!.toFixed(2)}`;
        break;
      }
    }
  }

  protected async offline(g: Graph): Promise<Parts> {
    const processor = await this.module(), { spec } = processor, kind = this.kind;
    if (kind === 'match') return offlineMatch(this.host(processor), g);
    if (kind === 'events') return offlineLegato(this.host(processor), g);
    if (spec.name === 'distortion') return offlineDistortion(this.host(processor), g);
    if (spec.name === 'upsampler') return offlineOversampling(this.host(processor), g);
    const inputs = spec.inputs ?? 2, name = this.input();
    const dry = this.generates() ? null : (await this.channels(g)).slice(0, 2);
    const seconds = dry ? dry[0]!.length / RATE : 8;
    // The key of a keyed or follower card, looped or cut to the input's length.
    const key = kind === 'keyed' || kind === 'follower' ? fit((await recording(this.key())).channels, dry![0]!.length) : null;
    let input: Float32Array[] | undefined;
    if (kind === 'keyed') input = [...dry!, ...key!];
    else if (kind === 'follower') input = key!;
    else if (inputs === 1) input = [dry ? mono(dry) : new Float32Array(Math.round(seconds * RATE))]; // the interpolator's: silence
    else if (kind === 'mix') {
      // the mixer's slots, each recording looped or cut to the render's length; the slots the card does not fill are silent
      const n = Math.round(seconds * RATE);
      input = Array.from({ length: inputs }, () => new Float32Array(n));
      for (const [k, slot] of MIX_SLOTS.entries()) {
        const [l, r] = fit((await recording(slot.recording)).channels, n);
        input[2 * k] = l!;
        input[2 * k + 1] = slot.invertRight ? r!.map((v) => -v) : r!;
      }
    }
    else if (inputs > 0) input = dry!.slice(0, inputs);
    const sample = spec.name === 'sample_source' ? await recording(name === 'mic' ? 'keys' : name) : undefined;
    // A module with latency needs a tail of at least that latency (README, Offline rendering).
    const latency = spec.name === 'pitch_shifter' ? pitchShifterLatency(RATE)
      : spec.name === 'sidechain_compressor' ? Math.round((this.params().lookahead ?? 0) * RATE) // its lookahead delays the audio
      : spec.name === 'clipper' ? clipperLatency(RATE, this.params()) : 0; // safety on at 2x and above: 1 ms
    const tail = /reverb|plate|delay|chorus|flanger/.test(spec.name) ? 1.5 : spec.name === 'limiter' ? this.capacity() ?? 0.005 : latency / RATE;
    const t0 = performance.now();
    let out = await processor.render({
      sampleRate: RATE, ...(input ? { input } : { frames: Math.round(seconds * RATE) }), params: this.params(), capacity: this.capacity(),
      events: OSCILLATORS.has(spec.name) ? (this.el.querySelector<HTMLInputElement>('[data-auto]')?.checked !== false
        ? pulsed({ note: this.params().note!, level: this.params().level! }, seconds, RATE) : [])
        : kind === 'value' ? valueSteps(this.params().value!, seconds) : pattern(spec.name, seconds), sample, tail,
    });
    const ms = performance.now() - t0, rendered = out[0]!.length / RATE;
    g.rendered = { ms, frames: out[0]!.length };
    // The pitch shifter's output comes `latency` frames late; dropping them lines it up with the input, so the on/off
    // switch and the match compare the same moment.
    if (latency) out = out.map((c) => c.subarray(latency));
    let play: Float32Array[] = out, draw: () => void, label = 'offline · out, rendered';
    switch (kind) {
      case 'modulator': case 'follower': {
        const mod = out[0]!;
        play = dry!.map((c) => c.map((v, i) => v * mod[i]!));
        label = kind === 'follower' ? `offline · the follower on the ${this.key()}: the input's gain` : 'offline · the modulator output, which is the input\'s gain';
        draw = () => series(this.canvas, [mod], 0, 1, this.position(play), ['output']);
        break;
      }
      case 'steps': {
        const values = out[0]!, tone = new Float32Array(values.length), p = this.params();
        let phase = 0;
        for (let i = 0; i < values.length; i++) { phase += noteHz(values[i]!) / RATE; tone[i] = 0.25 * (2 * Math.abs(2 * (phase % 1) - 1) - 1); }
        play = [tone, tone];
        label = 'offline · out as a MIDI note (triangle wave)';
        const lo = Math.min(p.from!, p.to!), hi = Math.max(p.from!, p.to!), pad = Math.max(0.5, (hi - lo) * 0.08);
        draw = () => series(this.canvas, [values], lo - pad, hi + pad, this.position(play), ['value']);
        break;
      }
      case 'value': {
        const values = out[0]!, tone = new Float32Array(values.length), steps = new Float32Array(values.length);
        const events = valueSteps(this.params().value!, seconds);
        for (const e of events) steps.fill(e.value, e.frame);
        let phase = 0;
        for (let i = 0; i < values.length; i++) { phase += noteHz(values[i]!) / RATE; tone[i] = 0.25 * (2 * Math.abs(2 * (phase % 1) - 1) - 1); }
        play = [tone, tone];
        label = 'offline · out as a MIDI note (triangle wave)';
        const before = this.el.querySelector<HTMLCanvasElement>('[data-before] canvas');
        draw = () => drawValues(before, this.canvas, steps, values, this.position(play));
        break;
      }
      case 'pitch': {
        const notes = out[0]!, tone = new Float32Array(notes.length);
        let phase = 0;
        for (let i = 0; i < notes.length; i++) { phase += noteHz(notes[i]!) / RATE; tone[i] = 0.25 * (2 * Math.abs(2 * (phase % 1) - 1) - 1); }
        play = [tone, tone];
        label = 'offline · the glide in MIDI notes, played by a triangle wave';
        draw = () => series(this.canvas, [notes], 48, 84, this.position(play), ['MIDI note']);
        break;
      }
      case 'meter': {
        play = dry!;
        const rows = out;
        const correlation = this.path === 'analysis/correlation_meter';
        const lines = this.path === 'analysis/yin'
          ? [rows[0]!.map((f, i) => (rows[1]![i]! >= 0.5 && f > 0 ? hzNote(f) : NaN))]
          : this.path === 'utilities/peak_meter' ? [rows[0]!.map(db), rows[1]!.map(db)]
            : correlation ? [rows[0]!, rows[1]!.map((x) => x / 60), rows[2]!.map((x) => x / 60)] : [rows[0]!, rows[1]!, rows[2]!];
        const [lo, hi, names] = this.path === 'analysis/yin' ? [40, 90, ['pitch (MIDI)']] : this.path === 'utilities/peak_meter' ? [-60, 3, ['peak L', 'peak R']]
          : correlation ? [-1, 1, ['correlation', 'balance / 60 dB', 'side over mid / 60 dB']] : [-60, 0, ['momentary', 'short-term', 'integrated']];
        label = 'offline · the readings over the whole recording';
        draw = () => {
          const p = this.position(play);
          series(this.canvas, lines, lo, hi, p, names);
          if (p !== null) this.reading(rows.map((c) => c[Math.min(c.length - 1, Math.floor(p * c.length))]!));
        };
        break;
      }
      case 'split': {
        const [low, high] = [this.bandGain(0), this.bandGain(2)];
        play = [0, 1].map((k) => out[k]!.map((v, i) => low * v + high * out[k + 2]![i]!));
        // a band or level change renders again (requested 2026-12-06: the picker did nothing while a render played)
        this.bands = () => {
          clearTimeout(this.rerender);
          this.rerender = setTimeout(() => { if (this.session?.mode === 'offline') void this.toggle('offline'); }, 150) as unknown as number;
        };
        draw = () => this.drawPlayback(heard(), started, duration);
        break;
      }
      default:
        // A delay line outputs only the delayed signal; the dry signal beside it is the glue code that makes an echo.
        if (spec.name === 'delay_line' && dry) {
          play = out.map((c, k) => c.map((v, i) => v + (dry[k]![i] ?? 0)));
          label = 'offline · the dry input plus the delay line\'s output';
        }
        if (kind === 'mix' && input) {
          // mono out: the low end beside a plain (L + R) / 2 of the same slots, where an inverted channel cancels
          const p = this.params(), slots = MIX_SLOTS.map((_, k) => p[`in${k + 1}`] ?? 0);
          const stereo = slots.some((m) => m === 2), monoOut = p.mode === 1 || (p.mode === 0 && !stereo);
          if (monoOut) {
            const plain = new Float32Array(out[0]!.length);
            slots.forEach((m, k) => {
              const l = input![2 * k]!, r = input![2 * k + 1]!;
              if (m === 1) for (let i = 0; i < plain.length; i++) plain[i]! += l[i] ?? 0;
              else if (m === 2) for (let i = 0; i < plain.length; i++) plain[i]! += 0.5 * ((l[i] ?? 0) + (r[i] ?? 0));
            });
            label = `offline · mono: below 200 Hz the mixer plays ${lowDb(out[0]!).toFixed(1)} dB, a plain (L + R) / 2 ${lowDb(plain).toFixed(1)} dB`;
          } else label = 'offline · out, stereo';
        }
        draw = () => this.drawPlayback(heard(), started, duration);
    }
    const level = this.el.querySelector('[data-tacho="change"]');
    // Meters play their input; every other card plays its render through the on/off and match switches.
    const route = kind === 'meter' ? null : await routeOffline(g, this.el, { dry: kind === 'generator' || kind === 'pitch' || kind === 'value' || kind === 'steps' || kind === 'mix' ? null : dry, variants: [play], changed: (h) => this.offer(h, RATE, encodeWav) });
    const player = route ?? playing(g, play.length === 1 ? [play[0]!, play[0]!] : play.slice(0, 2), true);
    const { started, duration } = player;
    this.startedAt = started;
    if (!route) this.offer(play, RATE, encodeWav);
    else if (route.loudness) { this.result.hidden = false; this.result.textContent = loudnessLine(route.loudness); }
    const heard = () => route?.heard() ?? play;
    this.screenLabel.textContent = label;
    this.say(`Rendered ${rendered.toFixed(1)} s in ${ms.toFixed(1)} ms · ${(rendered / (ms / 1000)).toFixed(0)}× real time`);
    return {
      stop: () => player.stop(),
      tick: () => {
        draw();
        if (level && dry) {
          // the module's own output, as live
          const p = this.position(play) ?? 0, at = Math.floor(p * play[0]!.length);
          const inDb = rmsDb(dry[0]!, at, 4096);
          if (inDb > -70) shadcn().tacho.value(level, Math.max(-24, Math.min(12, rmsDb(play[0]!, at, 4096) - inDb)));
        }
      },
    };
  }

  /** Where the playing render is, 0-1. */
  private position(channels: readonly Float32Array[]): number | null {
    const s = this.session;
    if (!s) return null;
    const duration = channels[0]!.length / RATE;
    return ((s.graph.context.currentTime - (this.startedAt ?? 0)) / duration) % 1;
  }
  private startedAt: number | null = null;
}
