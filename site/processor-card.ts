/** A processor's card: its knobs set the parameters, Live runs it in an AudioWorklet between rings (control changes go
 * through its control ring), Render renders the selected recording through a fresh instance and plays the result.
 * How the output is heard depends on the card's kind (site/catalog.ts): audio plays, a modulator's output is the
 * input's gain, a meter's readings move tachos while the input plays. Whatever plays a module's output reaches the
 * master through site/routing.ts, which owns the on/off and match loudness switches and the measured live delay, so a
 * card builds its paths and the switches behave the same on every card. VERIFIED: e2e/docs.ts runs every processor
 * card offline and live in Chromium and fails when one stays silent. */
import { clipperLatency } from 'defuss-audio-processors/effects/clipper';
import { bindCardTempo } from './tempo.ts';
import { audioRings, graphInput, graphOutput, isInstrument, MidiVoice, takesMidi, VOICES, type Bridge, type ParamEvent, type Processor } from 'defuss-audio-processors';
import { liveMidiMap, liveVoice, midiInputs, NO_MIDI, openMidiInput } from 'defuss-audio-processors/ui/patch/midi';
import { midiDevices } from './midi-select.ts';
import { DEMO_BEAT, DEMO_MIDI, demoMessages, demoMidi, isDemoMidi } from './rig/midi-demo.ts';
import { pitchShifterLatency } from 'defuss-audio-processors/effects/pitch_shifter';
import { encodeWav, lm1Collection, meter, mono, playing, recording, RingReader, RATE, source, type Graph, type RecordingName, type Session, type Source } from './audio.ts';
import { liveDistortion, liveLegato, liveMatch, liveOversampling, offlineDistortion, offlineLegato, offlineMatch, offlineOversampling, type DemoHost } from './demos.ts';
import { Card, rmsDb, shadcn } from './card.ts';
import { loudnessLine, routeLive, routeOffline, type LiveRoute } from './routing.ts';
import { series, spectrum } from 'defuss-audio-processors/ui/draw';
import { affectedBands, crossoverBands } from './bands.ts';
import { announceInput, announcePlay, announceStop, bindModuleView, RESET_EVENT, sequenceOf, type ModuleViewBinding } from 'defuss-audio-processors/ui/bind';
import { VIEWS, type ViewFile } from 'defuss-audio-processors/ui/views';
import { OSCILLATORS, pulseAt, pulsed } from './pulse.ts';
import { db, hzNote, noteHz } from 'defuss-audio-processors/ui/units';

type Parts = Omit<Session, 'card' | 'mode' | 'graph'>;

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

/** The Render pattern of a generator with ProcessorSpec.midi (the drum machines, the LM-1): the demo source its card's
 * MIDI in picks, else the demo beat, through its own MIDI map. */
function beat(spec: Processor['spec'], seconds: number, source: string): ParamEvent[] {
  if (spec.inputs !== 0 || !spec.midi) return [];
  return demoMessages(isDemoMidi(source) ? source : DEMO_BEAT, seconds).flatMap(([t, bytes]) => spec.midi!(bytes).map((c) => ({ frame: Math.round(t * RATE), ...c })));
}

export class ProcessorCard extends Card {
  readonly kind: string;
  private processor: Processor | null = null;
  private control: ((name: string, value: number) => void) | null = null;
  private rerender = 0;

  constructor(el: HTMLElement) {
    super(el);
    this.kind = el.dataset.kind!;
    // the module's view (src/ui/bind.ts): its controls report here, and this card plays them in its own session
    this.view = bindModuleView(el, { set: (name, v) => this.changed(name, v), send: (name, v) => this.send(name, v), site: () => this.bands?.() });
    // the module's own figures (its view file, src/ui/<path>.tsx): charts, measured curves, pads
    this.ready = (VIEWS[this.path]?.() ?? Promise.resolve({} as ViewFile)).then((file) => { this.file = file; if (file.bind) this.view.attach(file.bind); });
    // a MIDI in (plans/2026-12-09_22-58_midi-producers-transformer.md R1): a new choice restarts a live demo
    const midiIn = el.querySelector<HTMLSelectElement>('[data-card-midi-in]');
    midiIn?.addEventListener('change', () => { if (this.session?.mode === 'live') void this.toggle('live', true); });
    midiDevices(midiIn, midiInputs);
    // the page's tempo: the bpm knob follows the bottom bar's Tempo, and the beat pickers convert note lengths
    bindCardTempo(el, this.path.split('/')[1]!, (name, v) => this.setKnob(name, v));
    for (const t of el.querySelectorAll<HTMLButtonElement>('[data-band-picker] .toggle'))
      t.addEventListener('click', (e) => {
        e.stopPropagation(); // as the tabs' above
        for (const o of el.querySelectorAll('[data-band-picker] .toggle')) { o.setAttribute('aria-pressed', String(o === t)); o.setAttribute('tabindex', o === t ? '0' : '-1'); }
        this.bands?.();
      });
    // The chain pickers of the demos and the key picker restart a running session with the new choice.
    for (const select of el.querySelectorAll<HTMLSelectElement>('[data-chain], [data-shaper], [data-card-key]'))
      select.addEventListener('change', () => { if (this.session) void this.toggle(this.session.mode as 'live' | 'offline', true); });
  }

  private bands: (() => void) | null = null;
  private file: ViewFile | null = null;
  private readonly view: ModuleViewBinding;

  /** Moves a knob to `v`; the knob's change event updates the processor and the views. */
  private setKnob(name: string, v: unknown): void {
    this.view.setKnob(name, v);
  }

  private key(): RecordingName {
    return (this.el.querySelector<HTMLSelectElement>('[data-card-key]')?.value ?? 'groove') as RecordingName;
  }

  /** The parameter values the controls show now. */
  params(): Record<string, number> {
    return this.view.params();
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
    const sample = spec.name === 'lm1' ? await lm1Collection() : spec.name === 'sample_source' && this.input() !== 'mic' ? await recording(this.input() as RecordingName) : undefined;
    // The module's input rings, and what fills them: the bridge into them starts last, once the module and its route
    // run, as a bridge started earlier would queue the frames it took meanwhile for good (site/routing.ts routeLive).
    const rings = inputs > 0 ? audioRings(inputs, 16384) : null;
    let bridge: Bridge | null = null, feed: AudioNode | null = null;
    if (rings && kind === 'keyed') feed = pairs(ctx, [src!.node, key!.node]);
    else if (rings && key) feed = key.node;
    else if (rings && src) feed = src.node;
    else if (rings && kind === 'mix') {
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
      feed = merge;
    } else if (rings) {
      // the interpolator's input, silence: its value parameter drives it on the card
      const silence = new ConstantSourceNode(ctx, { offset: 0 });
      feed = silence;
      silence.start();
      stops.push(() => silence.stop());
    }
    // MIDI plays the module instead of its pattern (src/midi/voice.ts): it starts silent, and its notes come from the
    // demo phrase or a device
    const map = VOICES[spec.name], midiIn = this.el.querySelector<HTMLSelectElement>('[data-card-midi-in]')?.value ?? NO_MIDI;
    const voice = map && midiIn !== NO_MIDI ? new MidiVoice(map, params) : null, start = { ...params };
    if (voice) for (const e of voice.silence()) start[e.param] = e.value;
    const live = await processor.live(ctx, { channels: 2, params: start, capacity: this.capacity(), input: rings ?? undefined, frames: 16384, sample });
    // what the view keeps for the start (the volume shaper's custom shape), after the parameters
    for (const e of sequenceOf(this.el)) live.control.set(e.param, e.value);
    // the view hears that its module plays, and what it hears (a curve editor's cursor and input ghost)
    announcePlay(this.el, { context: ctx, start: ctx.currentTime });
    stops.push(() => announceStop(this.el));
    if (src && this.input() !== 'mic') announceInput(this.el, { channels: (await recording(this.input() as RecordingName)).channels, sampleRate: RATE });
    const from = { get frames() { return bridge?.frames ?? 0; } };
    meter(g, live);
    this.control = (name, value) => { if (!live.control.set(name, value)) this.say('Control ring full', true); };
    stops.push(() => { this.control = null; });
    if (voice) {
      const notes = liveVoice(ctx, live, voice, true);
      notes.plugMidi(1);
      const listen = (data: Uint8Array, time: number) => notes.receive('in', data, time);
      const input = isDemoMidi(midiIn) ? demoMidi(listen, midiIn) : await openMidiInput(midiIn, listen);
      stops.push(() => input.stop());
      this.control = (name, value) => notes.set(name, value);
    }
    // a module's own MIDI map (defuss_reverb's program changes and controllers, the drum machines' notes) from a demo
    // source or a device
    if (!voice && spec.midi && midiIn !== NO_MIDI) {
      const own = liveMidiMap(ctx, live, spec.midi, this.el), listen = (data: Uint8Array, time: number) => own.receive('in', data, time);
      const input = isDemoMidi(midiIn) ? demoMidi(listen, midiIn) : await openMidiInput(midiIn, listen);
      stops.push(() => { input.stop(); own.stop(); });
    }
    // an instrument (src/instrument.ts) takes every message as bytes
    if (takesMidi(live) && midiIn !== NO_MIDI) {
      const listen = (data: Uint8Array, time: number) => live.receive(data, time);
      const input = isDemoMidi(midiIn) ? demoMidi(listen, midiIn) : await openMidiInput(midiIn, listen);
      stops.push(() => input.stop());
    }
    // the Clear a view asks for (bind.ts RESET_EVENT)
    const clear = () => void live.control.reset();
    this.el.addEventListener(RESET_EVENT, clear);
    stops.push(() => this.el.removeEventListener(RESET_EVENT, clear));
    const inputTap = new AnalyserNode(ctx, { fftSize: 2048 });
    if (src) src.node.connect(inputTap);
    let readings: RingReader | null = null, tick: (() => void) | undefined, route: LiveRoute | null = null;
    const outTap = new Float32Array(2048), inTap = new Float32Array(2048);
    // The level-change tacho reads the module's own output, before the switches: with the match on, what is heard
    // has the input's loudness by design.
    const level = this.el.querySelector('[data-tacho="change"]'), moduleTap = level ? new AnalyserNode(ctx, { fftSize: 2048 }) : null;
    // every card that plays audio shows what it plays as the effects do (requested 2026-12-07): the spectrum, the
    // waveform over it, the cyan columns where the module acts, and the label "out"; why not the modulator's gain
    // curve: the user asked for one out screen for every card. VERIFIED: Playwright screenshots (2026-12-07).
    const screen = (bands = affectedBands(this.path, this.params())) => {
      spectrum(this.canvas, g.analyser, bands);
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
        if (!src || !rings) route = await routeLive(g, this.el, { dry: null, wet: live.output });
        else if (spec.name === 'delay_line') {
          // A delay line outputs only the delayed signal; the dry signal beside it is the glue code that makes an echo.
          const echo = new GainNode(ctx);
          (await graphOutput(ctx, { rings: live.output })).node.connect(echo);
          src.node.connect(echo);
          route = await routeLive(g, this.el, { dry: src.node, wet: echo });
        } else if (moduleTap) {
          const out = await graphOutput(ctx, { rings: live.output });
          out.node.connect(moduleTap);
          route = await routeLive(g, this.el, { dry: src.node, wet: out.node, held: () => from.frames - out.frames });
        } else route = await routeLive(g, this.el, { dry: src.node, wet: live.output, from });
        break;
      }
      case 'split': {
        const out = await graphOutput(ctx, { rings: live.output });
        const split = new ChannelSplitterNode(ctx, { numberOfOutputs: 4 }), merge = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
        const gains = [0, 1, 2, 3].map(() => new GainNode(ctx));
        out.node.connect(split);
        gains.forEach((gn, k) => { split.connect(gn, k); gn.connect(merge, 0, k % 2); });
        route = await routeLive(g, this.el, { dry: src!.node, wet: merge, held: () => from.frames - out.frames });
        this.bands = () => gains.forEach((gn, k) => gn.gain.setTargetAtTime(this.bandGain(k), ctx.currentTime, 0.01));
        this.bands();
        stops.push(() => { this.bands = null; });
        tick = () => screen(crossoverBands(this.params().cutoff!, this.bandGain(0), this.bandGain(2)));
        this.screenLabel.textContent = 'out';
        break;
      }
      case 'modulator': case 'follower': {
        const out = await graphOutput(ctx, { rings: live.output });
        const vca = new GainNode(ctx, { gain: 0 });
        src!.node.connect(vca);
        out.node.connect(vca.gain);
        route = await routeLive(g, this.el, { dry: src!.node, wet: vca });
        if (moduleTap) vca.connect(moduleTap); // the level change the modulator makes
        tick = screen;
        this.screenLabel.textContent = 'out';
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
        this.screenLabel.textContent = 'out';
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
        this.screenLabel.textContent = 'out';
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
        this.screenLabel.textContent = 'out';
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
        this.screenLabel.textContent = 'in';
        break;
      }
    }
    if (rings && feed) {
      bridge = await graphInput(ctx, { rings });
      feed.connect(bridge.node);
    }
    // Modulators that wait for gate or note-on events play Render's pattern live as well, so they are heard at once;
    // the event buttons still work, and the switch stops the pattern (the envelope was silent until Gate was pressed).
    // VERIFIED: e2e/docs.ts runs every modulator live without pressing a button and requires sound at the master.
    const auto = !voice && (kind === 'modulator' || kind === 'pitch') ? pattern(spec.name, 3600) : [];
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
    if (OSCILLATORS.has(spec.name) && !voice) {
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
    this.say(`Live at ${ctx.sampleRate / 1000} kHz in an AudioWorklet, input: ${this.input()}`);
    if (route) {
      const r = route, inner = tick;
      stops.push(() => r.stop());
      tick = () => { r.tick(); inner?.(); };
    }
    return { tick, stop: () => stops.forEach((f) => f()), delay: route ? () => route!.delay() : undefined };
  }

  /** Shows one frame of a meter's outputs on its tachos (the meter's view file maps them). */
  private reading(v: number[]): void {
    this.file?.reading?.(this.el, v);
  }

  protected async offline(g: Graph): Promise<Parts> {
    const processor = await this.module(), { spec } = processor, kind = this.kind;
    if (kind === 'match') return offlineMatch(this.host(processor), g);
    if (kind === 'events') return offlineLegato(this.host(processor), g);
    if (spec.name === 'distortion') return offlineDistortion(this.host(processor), g);
    if (spec.name === 'upsampler') return offlineOversampling(this.host(processor), g);
    const inputs = spec.inputs ?? 2, name = this.input();
    const dry = this.generates() ? null : (await this.channels(g)).slice(0, 2);
    if (dry) announceInput(this.el, { channels: dry, sampleRate: RATE });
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
    const sample = spec.name === 'lm1' ? await lm1Collection() : spec.name === 'sample_source' ? await recording(name === 'mic' ? 'keys' : name) : undefined;
    // A module with latency needs a tail of at least that latency (README, Offline rendering).
    const latency = spec.name === 'pitch_shifter' ? pitchShifterLatency(RATE)
      : spec.name === 'sidechain_compressor' ? Math.round((this.params().lookahead ?? 0) * RATE) // its lookahead delays the audio
      : spec.name === 'clipper' ? clipperLatency(RATE, this.params()) : 0; // safety on at 2x and above: 1 ms
    const tail = /reverb|delay|chorus|flanger/.test(spec.name) ? 1.5 : spec.name === 'limiter' ? this.capacity() ?? 0.005 : latency / RATE;
    // an instrument plays the demo source its MIDI in picks, else the demo phrase, as bytes on their frames
    const midiIn = this.el.querySelector<HTMLSelectElement>('[data-card-midi-in]')?.value ?? NO_MIDI;
    const midi = isInstrument(processor) ? demoMessages(isDemoMidi(midiIn) ? midiIn : DEMO_MIDI, seconds).map(([t, bytes]) => ({ frame: Math.round(t * RATE), bytes: Uint8Array.from(bytes) })) : null;
    const t0 = performance.now();
    let out = await processor.render({
      ...(midi ? { midi } : {}),
      sampleRate: RATE, ...(input ? { input } : { frames: Math.round(seconds * RATE) }), params: this.params(), capacity: this.capacity(),
      events: OSCILLATORS.has(spec.name) ? (this.el.querySelector<HTMLInputElement>('[data-auto]')?.checked !== false
        ? pulsed({ note: this.params().note!, level: this.params().level! }, seconds, RATE) : [])
        : kind === 'value' ? valueSteps(this.params().value!, seconds) : [...sequenceOf(this.el).map((e) => ({ frame: 0, ...e })), ...pattern(spec.name, seconds), ...beat(spec, seconds, midiIn)], sample, tail,
    });
    const ms = performance.now() - t0, rendered = out[0]!.length / RATE;
    g.rendered = { ms, frames: out[0]!.length };
    // The pitch shifter's output comes `latency` frames late; dropping them lines it up with the input, so the on/off
    // switch and the match compare the same moment.
    if (latency) out = out.map((c) => c.subarray(latency));
    let play: Float32Array[] = out, draw: () => void, label = 'out', note = '';
    switch (kind) {
      case 'modulator': case 'follower': {
        const mod = out[0]!;
        play = dry!.map((c) => c.map((v, i) => v * mod[i]!));
        draw = () => this.drawPlayback(heard(), started, duration);
        break;
      }
      case 'steps': {
        const values = out[0]!, tone = new Float32Array(values.length), p = this.params();
        let phase = 0;
        for (let i = 0; i < values.length; i++) { phase += noteHz(values[i]!) / RATE; tone[i] = 0.25 * (2 * Math.abs(2 * (phase % 1) - 1) - 1); }
        play = [tone, tone];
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
        const before = this.el.querySelector<HTMLCanvasElement>('[data-before] canvas');
        draw = () => drawValues(before, this.canvas, steps, values, this.position(play));
        break;
      }
      case 'pitch': {
        const notes = out[0]!, tone = new Float32Array(notes.length);
        let phase = 0;
        for (let i = 0; i < notes.length; i++) { phase += noteHz(notes[i]!) / RATE; tone[i] = 0.25 * (2 * Math.abs(2 * (phase % 1) - 1) - 1); }
        play = [tone, tone];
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
        label = 'in';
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
            note = `; mono below 200 Hz: ${lowDb(out[0]!).toFixed(1)} dB, a plain (L + R) / 2 ${lowDb(plain).toFixed(1)} dB`;
          }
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
    this.say(`Rendered ${rendered.toFixed(1)} s in ${ms.toFixed(1)} ms, ${(rendered / (ms / 1000)).toFixed(0)}× real time${note}`);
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
