/** The arp's MIDI out in a patch (requested 2026-12-13: the arp "should simply ALSO produce the same output as MIDI
 * output", to play any module that takes MIDI): its steps as notes (src/midi/arp-notes.ts) with the times of their
 * frames, as a device sends them, so a receiver plays each on its frame (site/rig/midi-demo.ts sends its phrase the
 * same way, 0.2 s ahead).
 * The live arp runs in the AudioWorklet, which sends no timed message out. So while a MIDI cable leaves the arp, a
 * second instance of its Wasm module runs on the main thread AHEAD seconds ahead of it, and its notes go out. A MIDI
 * cable restarts the arp on a frame AHEAD from now, with the copy starting there from the arp's current values, so
 * both play the same steps. Every later change to the arp (a knob, an event, a MIDI note's restart, a reset) reaches
 * both on the same frame (Control.follow): one the copy has passed lands on the first frame it has not made, up to
 * AHEAD later than without a MIDI cable. Cables into the arp's parameters move the live arp only, as the copy has no
 * audio graph, so with one its notes may part from its control output.
 * Why a copy rather than the live arp's output: that reaches the main thread only after it is computed, too late to
 * send a note ahead for its frame, and the rings it fills have one reader, the patch's control signal.
 * VERIFIED: e2e/docs.ts plays an arp's notes in C major on a sine in the patch editor. */
import type { Engine } from '../../engine.ts';
import type { Live } from '../../live.ts';
import { ArpNotes } from '../../midi/arp-notes.ts';
import { createEngine } from '../../offline.ts';
import type { Processor } from '../../processor.ts';
import { midiClock, type MidiListener } from './midi.ts';

/** How far the copy runs ahead (s), and how often it catches up (ms). */
const AHEAD = 0.15, TICK = 25;

export interface ArpOut {
  /** The listeners of the MIDI output. */
  send: Set<MidiListener>;
  /** A MIDI cable leaving the arp (+1) or pulled (-1): the first starts the copy, the last stops it. */
  plugSend(delta: number): void;
  stop(): void;
}

export async function arpOut(ctx: BaseAudioContext, processor: Processor, live: Live): Promise<ArpOut> {
  const module = await processor.load(), rate = ctx.sampleRate, send = new Set<MidiListener>();
  const emit = (data: Uint8Array, time: number) => { for (const l of send) l(data, time); };
  let run: { engine: Engine; notes: ArpNotes; timer: ReturnType<typeof setInterval> } | null = null, plugged = 0;
  // the live arp's frame now: where its clock (Live.first) is at the context's time, at least the frames it has made
  const now = () => (live.first === null ? live.control.position : Math.max(live.control.position, Math.round(ctx.currentTime * rate) - live.first));

  const start = () => {
    const params = Object.fromEntries(processor.spec.params.map((p) => [p.name, live.control.value(p.name)]));
    // copy frame f is the live arp's frame from + f
    const engine = createEngine(processor.spec, module, rate, 2, params), notes = new ArpNotes(), from = Math.ceil(now() + AHEAD * rate);
    live.control.follow({ at: (frame) => Math.max(frame, from + engine.position), heard: (frame, code, value) => void engine.schedule(frame - from, code, value) });
    live.control.set('restart', 1, from);
    const timer = setInterval(() => {
      const first = live.first;
      if (first === null) return;
      const until = Math.round((ctx.currentTime + AHEAD) * rate) - first - from, clock = midiClock(ctx);
      while (engine.position < until) {
        const at = engine.position, n = Math.min(engine.block, until - at);
        engine.process(n);
        for (const m of notes.block(engine.outputs[0]!.subarray(0, n), engine.outputs[1]!.subarray(0, n), at))
          emit(m.data, clock.toPerformance((first + from + m.frame) / rate));
      }
    }, TICK);
    run = { engine, notes, timer };
  };
  const end = () => {
    if (!run) return;
    clearInterval(run.timer);
    live.control.follow(null);
    const off = run.notes.stop();
    run = null;
    if (off) emit(off, 0);
  };
  return {
    send,
    plugSend: (delta) => {
      plugged = Math.max(0, plugged + delta);
      if (plugged > 0 && !run) start();
      else if (plugged === 0) end();
    },
    stop: end,
  };
}
