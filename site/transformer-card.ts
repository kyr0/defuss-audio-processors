/** The MIDI transformer's card (plans/2026-12-09_22-58_midi-producers-transformer.md R2): its view (the algorithm's
 * controls and the roll of what goes in and out) and a Live demo button. The demo phrase or a MIDI device goes through
 * the transformer to a MIDI device, the messages sent counted under the card, and the output plays on the library's
 * triangle oscillator through its MIDI voice (src/midi/voice.ts), so the transformation is heard without a device.
 * VERIFIED: e2e/docs.ts plays the card with each algorithm. */
import { graphOutput, MidiTransformer, MidiVoice, VOICES } from 'defuss-audio-processors';
import { bindModuleView } from 'defuss-audio-processors/ui/bind';
import type { MidiMonitor } from 'defuss-audio-processors/ui/midi-monitor';
import { describeMidi, liveVoice, midiInputs, midiOutputs, openMidiInput, openMidiOutput } from 'defuss-audio-processors/ui/patch/midi';
import { VIEWS } from 'defuss-audio-processors/ui/views';
import { begin, end, graph, liveReady, meter, type Session } from './audio.ts';
import { processorAt } from './demos.ts';
import { midiDevices } from './midi-select.ts';
import { demoMidi, isDemoMidi } from './rig/midi-demo.ts';

/** The oscillator the card plays the output on: its note follows the MIDI, its level is the loudest note's. */
const SYNTH = { note: 60, level: -14 };

export class TransformerCard {
  readonly path: string;
  readonly ready: Promise<void>;
  private monitor: MidiMonitor | null = null;
  private params: () => Record<string, number> = () => ({});
  private session: Session | null = null;
  private readonly live: HTMLButtonElement;
  private readonly status: HTMLOutputElement;

  constructor(readonly el: HTMLElement) {
    this.path = el.dataset.path!;
    this.live = el.querySelector('[data-action="live"]')!;
    this.status = el.querySelector('[data-status]')!;
    this.ready = VIEWS[this.path]!().then((file) => {
      this.monitor = file.monitor!(el);
      // the settings are read per message, so a change needs no message of its own
      const binding = bindModuleView(el, { set: () => undefined, send: () => undefined });
      this.params = () => binding.params();
    });
    this.live.addEventListener('click', () => void this.toggle());
    for (const select of el.querySelectorAll<HTMLSelectElement>('[data-card-midi-in], [data-card-midi-out]'))
      select.addEventListener('change', () => { if (this.session) void this.toggle(true); });
    midiDevices(el.querySelector('[data-card-midi-in]'), midiInputs);
    midiDevices(el.querySelector('[data-card-midi-out]'), midiOutputs);
  }

  private say(text: string, error = false): void {
    this.status.textContent = text;
    this.status.toggleAttribute('data-error', error);
  }

  /** Starts a live session, or ends the one it runs; `restart` starts it again (another input or output). */
  async toggle(restart = false): Promise<void> {
    if (this.session && !restart) return end(this.session);
    if (!liveReady()) return this.say('Live mode needs a cross-origin-isolated page: reload it (a normal reload; a hard reload skips the isolation).', true);
    await this.ready;
    end();
    this.say('Starting…');
    let g: Awaited<ReturnType<typeof graph>> | null = null;
    try {
      g = await graph();
      const ctx = g.context, from = this.el.querySelector<HTMLSelectElement>('[data-card-midi-in]')!.value, to = this.el.querySelector<HTMLSelectElement>('[data-card-midi-out]')!.value;
      const voice = new MidiVoice(VOICES.triangle!, SYNTH), start: Record<string, number> = { ...SYNTH };
      for (const e of voice.silence()) start[e.param] = e.value;
      const synth = await (await processorAt('producers/triangle')).live(ctx, { params: start });
      meter(g, synth);
      const out = await graphOutput(ctx, { rings: synth.output });
      out.node.connect(g.master);
      const notes = liveVoice(ctx, synth, voice, true);
      notes.plugMidi(1);
      const sink = await openMidiOutput(to), transformer = new MidiTransformer((Math.random() * 2 ** 32) >>> 0);
      const seen = this.el.querySelector<HTMLElement>('[data-midi-activity]');
      let count = 0;
      const listen = (data: Uint8Array, time: number) => {
        const at = time || performance.now(), sent = transformer.process(data, at, this.params());
        this.monitor?.heard({ data, time: at }, sent);
        for (const m of sent) {
          sink.send(m.data, m.time);
          notes.receive('in', m.data, m.time);
          count++;
        }
        const last = sent.at(-1);
        if (seen && last) { seen.dataset.midiActivity = String(count); seen.textContent = `${count} sent, last ${describeMidi(last.data)}`; }
      };
      const input = isDemoMidi(from) ? demoMidi(listen, from) : await openMidiInput(from, listen);
      const session: Session = {
        card: this.path, mode: 'live', graph: g, tick: () => this.monitor?.tick(),
        stop: () => { input.stop(); sink.stop(); synth.close(); out.close(); },
      };
      this.session = session;
      begin(session);
      this.say('Live: the MIDI in goes out transformed, heard on a triangle wave.');
    } catch (e) {
      if (g) void g.context.close().catch(() => undefined);
      this.say((e as Error).message, true);
    }
  }

  /** The page's session changed: the button says what it does. */
  sessionChanged(s: Session | null): void {
    const mine = s?.card === this.path ? s : null;
    this.session = mine;
    if (mine) this.el.dataset.active = 'live';
    else delete this.el.dataset.active;
    this.live.setAttribute('aria-pressed', String(!!mine));
    this.live.querySelector('span')!.textContent = mine ? 'Stop live demo' : 'Live demo';
  }
}
