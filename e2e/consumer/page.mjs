// Runs in Chromium: every processor of the package's exports live (AudioWorklet between rings) against its offline
// render, a live sample_source whose recording is swapped mid-run, then a graph chain, an FFT round trip and the taps
// of the example take, the notes of a sung phrase, the chord and the key of a guitar take and the tempo of a click
// track, each whole and streamed in render quanta.
// VERIFIED: make e2e (Chromium 151) finds 0 differing samples in every run.
import { audioRings, compileRack, createEngine, graphInput, graphOutput, liveRack, PreparedRack, RackSlot, ramp, renderRack, RingBuffer, RingReader } from 'defuss-audio-processors';
import { create as createFFT } from 'defuss-audio-processors/analysis/fft';
import { sliceActivation } from 'defuss-audio-processors/analysis/basic_pitch';
import { ChordGesture, rankAudio, rankNotes } from 'defuss-audio-processors/analysis/chords';
import { detectKey, KeyDetector } from 'defuss-audio-processors/analysis/key_detect';
import { detectTempo, TempoDetector } from 'defuss-audio-processors/analysis/tempo_detect';
import { SungNotes, sungNotes } from 'defuss-audio-processors/analysis/sung_notes';
import { detectTaps, TapDetector } from 'defuss-audio-processors/analysis/tapping';
import { clickTrack, defaultEvent, instrumentsOf, processors, sungPhrase, wasmModules } from './modules.mjs';
import { lm1Collection } from 'defuss-audio-processors/producers/lm1';
import { decodeWav } from './wav.mjs';

const SR = 48000;
const FRAMES = 20000; // not a multiple of the 128-frame quantum or the 256-frame block
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function noise(length, seed) {
  const x = new Float32Array(length);
  let s = seed >>> 0;
  for (let i = 0; i < length; i++) x[i] = 0.5 * ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 31 - 1);
  return x;
}

const errors = [];
const watch = (node, name) => node.addEventListener('processorerror', (e) => errors.push(`${name}: ${e.message ?? 'processorerror'}`));

// The limiter's capacity is its lookahead, which is its latency: 0.5 s would delay everything past the compared frames.
const CAPACITY = { limiter: 0.005 };
/** The capacity a run gives: the LM-1's is its collection's, which the module sizes (src/producers/lm1.ts). */
const capacityOf = (spec) => (spec.name === 'lm1' ? undefined : spec.capacity && (CAPACITY[spec.name] ?? 0.5));

async function liveEqualsOffline(context, processor, params, event, sweep, sample) {
  const { spec } = processor;
  const input = Array.from({ length: spec.inputs ?? 2 }, (_, c) => noise(FRAMES, c + 3));
  const events = event ? [{ frame: 7777, ...event }] : [];
  // A sweep over the whole input in 8-frame steps is 2,501 records: more than the worklet queues at once (1,024).
  const swept = sweep ? ramp(sweep.param, params[sweep.param], sweep.to, 0, FRAMES, 8) : [];
  // A generator (no inputs) renders FRAMES frames offline and runs on the audio clock live.
  const source = input.length ? { input } : { frames: FRAMES };
  const offline = await processor.render({ sampleRate: SR, ...source, params, events: [...events, ...swept], capacity: capacityOf(spec), sample });
  const live = await processor.live(context, { params, capacity: capacityOf(spec), frames: 32768, sample });
  watch(live.node, spec.name);
  for (const e of events) if (!live.control.set(e.param, e.value, e.frame)) throw new Error('control ring full');
  if (sweep && !live.control.ramp(sweep.param, sweep.to, FRAMES, 8)) throw new Error('control ring full');
  // Feed in uneven pieces while the worklet runs, as a producer thread would.
  const writers = live.input.map((s) => new RingBuffer(s, Float32Array));
  for (let at = 0; at < FRAMES; ) {
    const n = Math.min(FRAMES - at, 3001);
    if (writers.every((w) => w.available_write() >= n)) {
      writers.forEach((w, c) => w.push(input[c].subarray(at, at + n), n));
      at += n;
    } else await sleep(5);
  }
  const output = await readOutput(live, spec.name);
  // a generator computes its frame k at context frame first + k (Live.first): with its rings not full, first plus the
  // frames it made is the context's next frame, within a quantum or two of when the main thread reads both
  const drift = Math.round(context.currentTime * context.sampleRate) - ((live.first ?? NaN) + live.control.position);
  live.node.disconnect();
  return { name: spec.name + (sweep ? ' + ramp' : ''), channels: output.length, frames: FRAMES, position: live.control.position, differing: differing(output, offline), generator: spec.inputs === 0, drift };
}

/** The first FRAMES frames of a live node's output rings, once they are all there. */
async function readOutput(live, name) {
  const readers = live.output.map((s) => new RingBuffer(s, Float32Array));
  for (let t = 0; readers.some((r) => r.available_read() < FRAMES); t++) {
    if (t > 400) throw new Error(`${name}: live output stalled at ${readers.map((r) => r.available_read())}`);
    await sleep(10);
  }
  return readers.map((r) => {
    const out = new Float32Array(FRAMES);
    r.pop(out, FRAMES);
    return out;
  });
}

const differing = (output, offline) => output.reduce((n, c, k) => n + c.filter((v, i) => !Object.is(v, offline[k][i])).length, 0);

// Swaps the recording of a running sample_source, after a recording beyond its capacity was refused, and compares the
// output with an offline engine that loads the same recordings at the frame the worklet reports. Live, the frame is
// whichever quantum boundary the message reaches, so the check is that the reported frame is exact, not chosen.
async function swapEqualsOffline(context, processor) {
  const { spec } = processor;
  const params = { loop: 1 };
  const capacity = 0.5;
  const first = { sampleRate: 44100, channels: [noise(11025, 5), noise(11025, 6)] };
  const second = { sampleRate: SR, channels: [noise(9000, 7)] }; // mono at another rate
  const live = await processor.live(context, { params, capacity, frames: 32768, sample: first });
  watch(live.node, `${spec.name} swap`);
  for (let t = 0; live.control.position < 4096; t++) {
    if (t > 400) throw new Error(`${spec.name} swap: stalled at frame ${live.control.position}`);
    await sleep(5);
  }
  const refused = await live.loadSample({ sampleRate: SR, channels: [noise(SR, 8)] }).then((f) => `loaded at ${f}`, (e) => e.message);
  if (!/does not fit the processor's capacity/.test(refused)) errors.push(`${spec.name} swap: 1 s in a 0.5 s capacity: ${refused}`);
  const frame = await live.loadSample(second);
  if (!(frame >= 4096 && frame < FRAMES)) errors.push(`${spec.name} swap: landed at frame ${frame}, outside [4096, ${FRAMES})`);
  const output = await readOutput(live, `${spec.name} swap`);
  live.node.disconnect();
  const engine = createEngine(spec, await processor.load(), SR, 2, params, capacity);
  const offline = engine.outputs.map(() => new Float32Array(FRAMES));
  const run = (end) => {
    while (engine.position < end) {
      const at = engine.position, n = Math.min(engine.block, end - at);
      engine.process(n);
      engine.outputs.forEach((b, c) => offline[c].set(b.subarray(0, n), at));
    }
  };
  engine.loadSample(first);
  run(frame);
  engine.loadSample(second); // also proves loadSample left the caller's arrays intact
  run(FRAMES);
  return { name: `${spec.name} + swap`, channels: output.length, frames: FRAMES, position: live.control.position, differing: differing(output, offline), generator: true, swapFrame: frame, refused };
}

async function graphChain(context, saturate, svf) {
  const osc = new OscillatorNode(context, { frequency: 440, type: 'sawtooth' });
  const source = await graphInput(context, { channels: 2 });
  const drive = await saturate.live(context, { input: source.rings, params: { drive: 6 } });
  const filter = await svf.live(context, { input: drive.output, params: { cutoff: 1500, q: 2 } });
  const sink = await graphOutput(context, { rings: filter.output });
  watch(source.node, 'graphInput');
  watch(drive.node, 'saturate chain');
  watch(filter.node, 'svf chain');
  watch(sink.node, 'graphOutput');
  const analyser = new AnalyserNode(context, { fftSize: 4096 });
  osc.connect(source.node);
  sink.node.connect(analyser).connect(context.destination);
  osc.start();
  await sleep(1500);
  const buffer = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(buffer);
  const rms = Math.sqrt(buffer.reduce((e, v) => e + v * v, 0) / buffer.length);
  const lostAfterStart = sink.lost;
  const counts = { captured: source.frames, saturated: drive.control.position, filtered: filter.control.position, played: sink.frames };
  // close(): every node of the chain stops for good, so its counter stands still from the next quantum on
  for (const n of [source, drive, filter, sink]) n.close();
  await sleep(100);
  const counters = () => [source.frames, drive.control.position, filter.control.position, sink.frames];
  const at = counters();
  await sleep(400);
  const closed = counters().every((v, k) => v === at[k]);
  osc.stop();
  return { ...counts, dropped: source.lost, underrunFrames: lostAfterStart, rms, closed };
}

// Live.modulate: a constant control signal of 1, bridged from the graph into a ring, opens a 200 Hz lowpass on noise
// by its knob's whole turn (to 20 kHz), so more of the noise passes; ending the modulation closes it again.
async function modulation(context, svf) {
  const buffer = new AudioBuffer({ length: 48000, numberOfChannels: 2, sampleRate: context.sampleRate });
  for (const c of [0, 1]) buffer.getChannelData(c).set(noise(48000, 3 + c));
  const src = new AudioBufferSourceNode(context, { buffer, loop: true });
  const input = await graphInput(context, { channels: 2 });
  const filter = await svf.live(context, { input: input.rings, params: { mode: 0, cutoff: 200, q: 0.7 } });
  const sink = await graphOutput(context, { rings: filter.output });
  const analyser = new AnalyserNode(context, { fftSize: 4096 });
  src.connect(input.node);
  sink.node.connect(analyser);
  src.start();
  const level = async () => {
    await sleep(500);
    const b = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(b);
    return Math.sqrt(b.reduce((e, v) => e + v * v, 0) / b.length);
  };
  const closed = await level();
  const control = new ConstantSourceNode(context, { offset: 1 }), mod = await graphInput(context, { channels: 1 });
  control.connect(mod.node);
  control.start();
  filter.modulate('cutoff', mod.rings[0], { min: 20, max: 20000, scale: { kind: 'exponential' } });
  const open = await level();
  filter.modulate('cutoff', null);
  const after = await level();
  for (const n of [input, filter, sink, mod]) n.close();
  src.stop();
  control.stop();
  return { closed, open, after };
}

// A rack played live in an OfflineAudioContext equals its offline render, sample for sample after its latency
// (plans/01-existing-processors-20261210-bfd26955.md A3): a pitch shift up a fifth ducked by a drawn curve on the
// clock and gated by steps, over the dry input, with a bypass switched, a gain changed and a MIDI note held during the
// run (plans/01 A8: the note's gate opens the wet gain further from frame 4000 to 25000), and the duck curve edited.
async function rackPlayback(pitchShifter) {
  const frames = 30000, input = [noise(frames, 11), noise(frames, 12)];
  const doc = {
    nodes: [
      { id: 'up', kind: 'processor', processor: 'effects/pitch_shifter', params: { semitones: 7 } },
      { id: 'duck', kind: 'curve', curve: { format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { beats: 1 }, points: [{ id: 'a', x: 0, y: 0, segment: 'power', power: -3 }, { id: 'b', x: 0.75, y: 1, segment: 'hold' }] } },
      { id: 'gate', kind: 'steps', pattern: { format: 'defuss-steps', version: 1, division: 0.25, steps: [{ level: 1 }, { level: 0.5, ratchet: 2 }, { level: 1, probability: 0.5 }], seed: 3 } },
      { id: 'wet', kind: 'gain', gain: 0.2 }, { id: 'dry', kind: 'gain', gain: 0.5 }, { id: 'keys', kind: 'midi', filter: { channel: 0 } },
    ],
    audio: [{ from: 'input', to: 'up' }, { from: 'up', to: 'wet' }, { from: 'wet', to: 'output' }, { from: 'input', to: 'dry' }, { from: 'dry', to: 'output' }],
    mod: [{ from: 'duck', to: 'wet', param: 'gain', amount: 0.8, range: { min: 0, max: 1, scale: { kind: 'linear' } } }, { from: 'gate', to: 'dry', param: 'gain', amount: 0.5, range: { min: 0, max: 1, scale: { kind: 'linear' } } }, { from: 'keys', to: 'wet', param: 'gain', amount: 0.3, range: { min: 0, max: 1, scale: { kind: 'linear' } } }],
    tempo: [{ beat: 0, bpm: 140 }],
  };
  const events = [{ frame: 0, kind: 'play' }, { frame: 9000, kind: 'bypass', node: 'up', on: true }, { frame: 17000, kind: 'bypass', node: 'up', on: false }, { frame: 21000, kind: 'base', node: 'dry', param: 'gain', value: 0.25 },
    { frame: 4000, kind: 'midi', node: 'keys', data: [0x90, 60, 100] }, { frame: 25000, kind: 'midi', node: 'keys', data: [0x80, 60, 0] },
    // a curve edit with a 2 ms fade (plans/01 A2), baked by liveRack before it reaches the worklet
    { frame: 15000, kind: 'curve', node: 'duck', fade: 0.002, curve: { format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { beats: 0.5 }, points: [{ id: 'a', x: 0, y: 1, segment: 'line' }, { id: 'b', x: 0.6, y: 0.1, segment: 'hold' }] } }];
  const processors = { 'effects/pitch_shifter': pitchShifter };
  const offline = await renderRack(doc, { sampleRate: SR, processors, input, events });
  const context = new OfflineAudioContext({ numberOfChannels: 2, length: frames + 2048, sampleRate: SR });
  const buffer = new AudioBuffer({ length: frames, numberOfChannels: 2, sampleRate: SR });
  input.forEach((x, c) => buffer.getChannelData(c).set(x));
  const source = new AudioBufferSourceNode(context, { buffer });
  const rack = await liveRack(context, doc, { processors, events });
  source.connect(rack.node).connect(context.destination);
  source.start(0);
  const played = await context.startRendering();
  let differing = 0;
  for (let c = 0; c < 2; c++) {
    const live = played.getChannelData(c);
    for (let n = 0; n < frames; n++) if (live[n + rack.latency] !== offline[c][n]) differing++;
  }
  // the meters (plans/01 A3 telemetry): the output's peak is the played buffer's, the input's the source's
  const meters = rack.meters(), peakOf = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const metered = [0, 1].every((c) => meters.output[c] === peakOf(played.getChannelData(c)) && meters.input[c] === peakOf(input[c]));
  return { latency: rack.latency, differing, metered, rms: Math.sqrt(offline[0].reduce((e, v) => e + v * v, 0) / frames) };
}

// A rack replaced while it plays (plans/01-existing-processors-20261210-bfd26955.md A3): at frame 4096 a half gain is
// replaced by a pitch shift up a fifth (its latency 2047) on frame 12000 with a 10 ms crossfade, its gain halved again
// on frame 14000 by an event sent with it; a replacement of a revision the rack never had is refused. The played
// stream equals RackSlot's offline, frame for frame (no latency trim: the latency changes on the swap).
async function rackReplace(pitchShifter) {
  const frames = 188 * 128, input = [noise(frames, 21), noise(frames, 22)], processors = { 'effects/pitch_shifter': pitchShifter };
  const first = { nodes: [{ id: 'g', kind: 'gain', gain: 0.5 }], audio: [{ from: 'input', to: 'g' }, { from: 'g', to: 'output' }] };
  const second = { nodes: [{ id: 'up', kind: 'processor', processor: 'effects/pitch_shifter', params: { semitones: 7 } }, { id: 'g', kind: 'gain', gain: 0.5 }],
    audio: [{ from: 'input', to: 'up' }, { from: 'up', to: 'g' }, { from: 'g', to: 'output' }] };
  const swap = { frame: 12000, fade: 0.01, events: [{ frame: 14000, kind: 'base', node: 'g', param: 'gain', value: 0.25 }] };
  // offline: RackSlot in 128-frame blocks, the replacement given before the block at 4096
  const options = { sampleRate: SR, processors, maxBlockFrames: 128 }, plan = await compileRack(second, options);
  const slot = new RackSlot(await PreparedRack.prepare(first, options)), offline = [new Float32Array(frames), new Float32Array(frames)];
  const block = [new Float32Array(128), new Float32Array(128)];
  let offlineReply;
  for (let f = 0; f < frames; f += 128) {
    if (f === 4096) slot.replace(plan, { revision: 0, ...swap, tempo: null }, (r) => (offlineReply = r));
    slot.processInto(input.map((x) => x.subarray(f, f + 128)), block, 128);
    for (let c = 0; c < 2; c++) offline[c].set(block[c], f);
  }
  // live: the same replacement sent while the context is suspended at frame 4096
  const context = new OfflineAudioContext({ numberOfChannels: 2, length: frames, sampleRate: SR });
  const buffer = new AudioBuffer({ length: frames, numberOfChannels: 2, sampleRate: SR });
  input.forEach((x, c) => buffer.getChannelData(c).set(x));
  const source = new AudioBufferSourceNode(context, { buffer }), rack = await liveRack(context, first, { processors });
  source.connect(rack.node).connect(context.destination);
  source.start(0);
  let replaced, stale;
  context.suspend(4096 / SR).then(async () => {
    replaced = rack.replace(second, swap);
    // a replacement of a revision the rack never had is refused at once, even while suspended; its courier follows the
    // first one's, so its reply also says the worklet holds the replacement before rendering resumes
    stale = await rack.replace(first, { revision: 5 });
    await context.resume();
  });
  const played = await context.startRendering();
  let differing = 0;
  for (let c = 0; c < 2; c++) {
    const live = played.getChannelData(c);
    for (let n = 0; n < frames; n++) if (live[n] !== offline[c][n]) differing++;
  }
  const result = { differing, reply: await replaced, offlineReply, stale, revision: rack.revision, playing: rack.playing, latency: rack.latency, swapped: offline[0][13000] !== Math.fround(0.5 * input[0][13000]) };
  rack.close();
  return { ...result, afterClose: await rack.replace(first).then(() => 'taken', (e) => e.message) };
}

// Telemetry (plans/01-existing-processors-20261210-bfd26955.md A3): a live limiter's gain reduction on a 0 dBFS tone,
// folded by the worklet every quantum, equals PreparedRack's offline reading over the same frames.
async function rackTelemetry(limiter) {
  const frames = 94 * 128, x = Float32Array.from({ length: frames }, (_, i) => Math.sin((2 * Math.PI * 997 * i) / SR));
  const doc = { nodes: [{ id: 'lim', kind: 'processor', processor: 'effects/limiter' }], audio: [{ from: 'input', to: 'lim' }, { from: 'lim', to: 'output' }] };
  const processors = { 'effects/limiter': limiter };
  const offline = await PreparedRack.prepare(doc, { sampleRate: SR, processors, maxBlockFrames: 128 }), block = [new Float32Array(128), new Float32Array(128)];
  for (let f = 0; f < frames; f += 128) offline.processInto([x.subarray(f, f + 128), x.subarray(f, f + 128)], block, 128);
  const context = new OfflineAudioContext({ numberOfChannels: 2, length: frames, sampleRate: SR });
  const buffer = new AudioBuffer({ length: frames, numberOfChannels: 2, sampleRate: SR });
  for (let c = 0; c < 2; c++) buffer.getChannelData(c).set(x);
  const source = new AudioBufferSourceNode(context, { buffer }), rack = await liveRack(context, doc, { processors });
  source.connect(rack.node).connect(context.destination);
  source.start(0);
  await context.startRendering();
  return { live: rack.telemetry(), offline: offline.telemetry() };
}

// A rack whose sample player names a recording (plans/01 A3 assets): live in an OfflineAudioContext it plays what the
// offline render plays, every sample; the recording reaches the worklet inside the compiled plan.
async function rackSample(sampleSource) {
  const frames = 60 * 128, assets = { tone: { sampleRate: 44100, channels: [Float32Array.from({ length: 6000 }, (_, i) => 0.5 * Math.exp(-i / 2000) * Math.sin((2 * Math.PI * 330 * i) / 44100))] } };
  const doc = { nodes: [{ id: 's', kind: 'processor', processor: 'producers/sample_source', sample: 'tone', params: { loop: 0 } }], audio: [{ from: 's', to: 'output' }] };
  const processors = { 'producers/sample_source': sampleSource };
  const [offline] = await renderRack(doc, { sampleRate: SR, processors, assets, frames });
  const context = new OfflineAudioContext({ numberOfChannels: 2, length: frames, sampleRate: SR });
  const rack = await liveRack(context, doc, { processors, assets });
  rack.node.connect(context.destination);
  const live = (await context.startRendering()).getChannelData(0);
  let differing = 0;
  for (let i = 0; i < frames; i++) if (!Object.is(live[i], offline[i])) differing++;
  return { differing, peak: Math.max(...offline.map(Math.abs)) };
}

// A set due at frame 192 lands on frame 192 with a cable carrying zeros on its parameter, as without one
// (plans/01-existing-processors-20261210-bfd26955.md A1: before the fix the cable moved it to frame 0).
async function cabledSet(context, interpolator) {
  const firstOne = async (cabled) => {
    const input = audioRings(1, 4096);
    const node = await interpolator.live(context, { input, params: { value: 0, time: 0 } });
    if (cabled) {
      const [ring] = audioRings(1, 4096);
      new RingBuffer(ring, Float32Array).push(new Float32Array(1024));
      node.modulate('value', ring, { min: 0, max: 1, scale: { kind: 'linear' } });
    }
    node.control.set('value', 1, 192);
    await sleep(100); // the modulate message reaches the audio thread before any input does
    new RingBuffer(input[0], Float32Array).push(new Float32Array(1024));
    await sleep(200);
    const out = new Float32Array(1024), got = new RingBuffer(node.output[0], Float32Array).pop(out);
    node.close();
    return got === 1024 ? out.findIndex((v) => v === 1) : `only ${got} frames`;
  };
  return { uncabled: await firstOne(false), cabled: await firstOne(true) };
}

/** An instrument of defuss-va-synth live (the package's src/instrument.ts): its output rings stay silent until notes
 * sent through receive() play; with `cable`, a parameter cable (a ring the page fills with 0.8 of the knob's turn) opens
 * the LA-303's cutoff from 10, so the same notes come out brighter (the RMS of the output's first difference over its
 * RMS) than they did twice before it. */
async function instrumentLive(context, p, key, cable = false) {
  const live = await p.live(context, { params: cable ? { cutoff: 10 } : {}, frames: 65536 }), reader = new RingReader(live.output);
  const take = async (ms) => {
    const parts = [], end = performance.now() + ms;
    while (performance.now() < end) { await new Promise((r) => setTimeout(r, 20)); parts.push(reader.read()[0].slice()); }
    const out = new Float32Array(parts.reduce((n, a) => n + a.length, 0));
    parts.reduce((at, a) => (out.set(a, at), at + a.length), 0);
    return out;
  };
  const notes = () => { const t = performance.now() + 50; for (let k = 0; k < 4; k++) { live.receive([0x90, key, 100], t + 250 * k); live.receive([0x80, key, 0], t + 250 * k + 200); } };
  const peak = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const brightness = (x) => { let d = 0, e = 0; for (let i = 1; i < x.length; i++) { d += (x[i] - x[i - 1]) ** 2; e += x[i] ** 2; } return Math.sqrt(d / Math.max(e, 1e-12)); };
  await take(300);
  const quiet = peak(await take(200));
  notes();
  const first = await take(1200), result = { quiet, loud: peak(first), frames: live.control.position };
  if (cable) {
    notes();
    const again = brightness(await take(1200));
    const [ring] = audioRings(1, 4096);
    new RingBuffer(ring, Float32Array).push(Float32Array.of(0.8));
    live.modulate('cutoff', ring);
    await take(100);
    notes();
    Object.assign(result, { dark: Math.max(brightness(first), again), bright: brightness(await take(1200)) });
  }
  live.close();
  return result;
}

try {
  if (!crossOriginIsolated) throw new Error('page is not cross-origin isolated');
  const context = new AudioContext({ sampleRate: SR });
  await context.resume();
  const everything = await processors(await (await fetch('./node_modules/defuss-audio-processors/package.json')).json(), (s) => import(s));
  const all = wasmModules(everything), instruments = Object.fromEntries(instrumentsOf(everything).map((p) => [p.spec.name, p]));
  const byName = Object.fromEntries(all.map((p) => [p.spec.name, p]));
  // Chosen settings per module; any other module runs with default parameters and defaultEvent.
  const chosen = {
    onepole_filter: [{ mode: 1, cutoff: 300 }, { param: 'cutoff', value: 3000 }],
    trapezoidal_svf: [{ mode: 5, cutoff: 1200, q: 3, gain: 9 }, { param: 'gain', value: -6 }],
    adaa_saturate: [{ shape: 2, drive: 12 }, { param: 'shape', value: 0 }],
    delay_line: [{ time: 0.003 }, { param: 'time', value: 0.01 }],
    defuss_reverb: [{ mode: 0, decay: 1.2, preDelay: 20 }, { param: 'highCut', value: 3000 }], // its Classic Plate
    dm909: [{}, { param: 'kick', value: 120 }], dm808: [{}, { param: 'bd', value: 120 }], // a hit on its frame
    // a note on its frame (key 60 of the collection's first multisound), from the docs' ten-sound collection
    lm1: [{}, { param: 'noteOn', value: 100 }, lm1Collection(await (await fetch('./lm1.dmw')).arrayBuffer(), SR)],
    yin: [{ hop: 0.005, fmax: 4000 }, { param: 'threshold', value: 0.3 }],
    distortion: [{ type: 3, drive: 12 }, { param: 'type', value: 5 }],
    multiband_compressor: [{}, { param: 'enabledBands', value: 2 }], // a band layout change resets the state
    // Short stereo echoes inside the 20,000 compared frames, then a switch to ping-pong.
    delay: [{ frequency: 20, frequencyAux: 30, style: 1, wet: 0.5 }, { param: 'style', value: 2 }],
    reverb: [{ decay: 1, wet: 0.5 }, { param: 'size', value: 0.8 }],
    chorus: [{ voices: 2, frequency: 2 }, { param: 'voices', value: 4 }],
    flanger: [{ frequency: 2, feedback: 0.7 }, { param: 'center', value: 72 }],
    equalizer: [{ lowGain: 9 }, { param: 'bandMode', value: 1 }],
    limiter: [{ ceiling: -12 }, { param: 'release', value: 0.5 }],
    loudness_meter: [{}, { param: 'running', value: 0 }], // pauses the meter; the default event would set running to 1
    // A looped 0.25 s recording at 44.1 kHz (resampled to 48 kHz), retriggered by the note-on.
    sample_source: [{ loop: 1 }, { param: 'noteOn', value: 1 }, { sampleRate: 44100, channels: [noise(11025, 5), noise(11025, 6)] }],
  };
  const runs = [];
  for (const p of all) {
    const [params, event, sample] = chosen[p.spec.name] ?? [{}, defaultEvent(p.spec)];
    runs.push(await liveEqualsOffline(context, p, params, event, undefined, sample));
  }
  runs.push(await liveEqualsOffline(context, byName.trapezoidal_svf, { mode: 0, cutoff: 200, q: 2 }, { param: 'q', value: 8 }, { param: 'cutoff', to: 9000 }));
  runs.push(await swapEqualsOffline(context, byName.sample_source));
  const fft = await createFFT(512);
  fft.time.set(noise(512, 9));
  const original = fft.time.slice();
  fft.forward();
  const roundTrip = Math.max(...fft.inverse().map((v, i) => Math.abs(v / 512 - original[i])));
  const chain = await graphChain(context, byName.adaa_saturate, byName.trapezoidal_svf);
  const modulated = await modulation(context, byName.trapezoidal_svf);
  const cabled = await cabledSet(context, byName.interpolator);
  const rack = await rackPlayback(byName.pitch_shifter);
  const replaced = await rackReplace(byName.pitch_shifter);
  const telemetry = await rackTelemetry(byName.limiter);
  const rackSampled = await rackSample(byName.sample_source);
  const played = {
    la303: await instrumentLive(context, instruments.la303, 45, true), ls101: await instrumentLive(context, instruments.ls101, 57),
    jl8000: await instrumentLive(context, instruments.jl8000, 57),
    vaccine_b: await instruments.vaccine_b.live(context).then((l) => { l.close(); return 'played'; }, (e) => e.message),
  };
  await context.close();
  // The tap example with the profile defuss-drum-machine saved: one call, then 128-frame pushes as a worklet sends them.
  const take = decodeWav(new Uint8Array(await (await fetch('./tap-example.wav')).arrayBuffer())).channels[0];
  const profile = await (await fetch('./tap-example-profile.json')).json();
  const whole = await detectTaps(take, profile), detector = await TapDetector.open(profile), streamed = [];
  for (let at = 0; at < take.length; at += 128) streamed.push(...detector.push(take.subarray(at, at + 128)));
  streamed.push(...detector.finish());
  const tapping = { frames: whole.map((t) => t.frame), streamed: streamed.map((t) => t.frame) };
  // The sung phrase: one call, then 128-frame pushes.
  const phrase = sungPhrase([60, 64, 67], 48000), singer = await SungNotes.open({ sampleRate: 48000 });
  for (let at = 0; at < phrase.length; at += 128) singer.push(phrase.subarray(at, at + 128));
  const sung = { notes: (await sungNotes(phrase, { sampleRate: 48000 })).notes.map((n) => n.midi), streamed: singer.finish().notes.map((n) => n.midi) };
  // The guitar take's chord (Basic Pitch by default, and fusion): one call, then 128-frame pushes into a gesture; the
  // sung phrase ranked by name; Basic Pitch on the 440 Hz sine.
  const guitar = decodeWav(new Uint8Array(await (await fetch('./c-major.wav')).arrayBuffer()));
  const gesture = await ChordGesture.open({ sampleRate: guitar.sampleRate });
  for (let at = 0; at < guitar.channels[0].length; at += 128) gesture.push(guitar.channels[0].subarray(at, at + 128));
  const sungMidi = (await sungNotes(phrase, { sampleRate: 48000 }));
  const chords = {
    whole: (await rankAudio(guitar)).choices.map((c) => c.chord),
    fusion: (await rankAudio(guitar, { engine: 'fusion' })).choices.map((c) => c.chord),
    streamed: gesture.finish().choices.map((c) => c.chord),
    sine: Array.from(await sliceActivation(Float32Array.from({ length: 12128 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 22050)))),
    notes: rankNotes(sungMidi.notes.map((n) => n.midi), { bass: sungMidi.lowest }).choices.map((c) => c.chord),
  };
  // The guitar take's key and a 128 BPM click track's tempo: one call, then 128-frame pushes.
  const keyStream = await KeyDetector.open({ sampleRate: guitar.sampleRate });
  for (let at = 0; at < guitar.channels[0].length; at += 128) keyStream.push(guitar.channels[0].subarray(at, at + 128));
  const key = { best: (await detectKey(guitar)).keys[0], streamed: keyStream.finish().keys[0]?.key };
  const clicks = clickTrack(128, 0.25, 10, 48000), tempoStream = await TempoDetector.open({ sampleRate: 48000 });
  for (let at = 0; at < clicks.length; at += 128) tempoStream.push(clicks.subarray(at, at + 128));
  const beat = await detectTempo({ sampleRate: 48000, channels: [clicks] });
  const tempo = { bpm: beat.bpm, beatOffset: beat.beatOffset, streamed: tempoStream.finish().bpm };
  window.__result = { ok: errors.length === 0, errors, runs, expectedRuns: all.length + 2, chain, modulated, cabled, rack, replaced, telemetry, rackSampled, instruments: played, fft: { size: 512, roundTrip }, tapping, sung, chords, key, tempo, sampleRate: context.sampleRate };
} catch (e) {
  window.__result = { ok: false, errors: [...errors, String(e?.stack ?? e)] };
}
document.getElementById('state').textContent = 'done';
