/** The recorders' cards (plans/2026-12-09_17-05_recorders.md D4): the recorder's own view (src/ui/recorders), as a
 * patch window shows it, and a Live demo button that attaches it to a session of the page. The sample recorder
 * records the chosen recording (heard while it plays) or the microphone (not heard: through speakers it would feed
 * back) and plays into the master; the MIDI recorder records the demo phrase or a MIDI device and plays to a MIDI
 * device, the messages it sends counted under it. The take stays in the card while no session plays, so it loads,
 * draws, downloads and clears without one.
 * VERIFIED: e2e/docs.ts records, plays and downloads on both cards. */
import { graphInput } from 'defuss-audio-processors';
import { bindModuleView } from 'defuss-audio-processors/ui/bind';
import { describeMidi, isMidiDevice, midiInputs, midiOutputs, openMidiInput, openMidiOutput } from 'defuss-audio-processors/ui/patch/midi';
import type { MidiMedium } from 'defuss-audio-processors/ui/recorders/midi';
import type { Recorder, RecorderIo } from 'defuss-audio-processors/ui/recorders/recorder';
import { VIEWS } from 'defuss-audio-processors/ui/views';
import { begin, end, graph, liveReady, source, type Input, type Session } from './audio.ts';
import { DEMO_MIDI, demoMidi } from './rig/midi-demo.ts';

export class RecorderCard {
  readonly path: string;
  readonly ready: Promise<void>;
  private recorder: Recorder | null = null;
  private session: Session | null = null;
  private position = 0;
  private readonly live: HTMLButtonElement;
  private readonly status: HTMLOutputElement;

  constructor(readonly el: HTMLElement) {
    this.path = el.dataset.path!;
    this.live = el.querySelector('[data-action="live"]')!;
    this.status = el.querySelector('[data-status]')!;
    this.ready = VIEWS[this.path]!().then((file) => {
      this.recorder = file.recorder!(el);
      const binding = bindModuleView(el, { set: (name, v) => this.set(name, v), send: (name, v) => this.set(name, v) });
      this.position = binding.params().position ?? 0;
    });
    this.live.addEventListener('click', () => void this.toggle());
    for (const select of el.querySelectorAll<HTMLSelectElement>('[data-card-input], [data-card-midi-in], [data-card-midi-out]')) {
      select.addEventListener('change', () => { if (this.session) void this.toggle(true); });
    }
    // the devices are listed once a MIDI select is used, which asks for MIDI access
    this.devices('[data-card-midi-in]', midiInputs);
    this.devices('[data-card-midi-out]', midiOutputs);
  }

  private set(name: string, value: number): void {
    if (name === 'position') this.position = value;
  }

  private devices(selector: string, list: () => Promise<{ value: string; label: string }[]>): void {
    const select = this.el.querySelector<HTMLSelectElement>(selector);
    if (!select) return;
    let listed = false;
    const fill = () => {
      if (listed) return;
      listed = true;
      void list().then((devices) => select.append(...devices.filter((d) => isMidiDevice(d.value)).map((d) => Object.assign(document.createElement('option'), { value: d.value, textContent: d.label }))));
    };
    select.addEventListener('pointerdown', fill);
    select.addEventListener('focus', fill);
  }

  private say(text: string, error = false): void {
    this.status.textContent = text;
    this.status.toggleAttribute('data-error', error);
  }

  /** Starts a live session for the recorder, or ends the one it runs; `restart` starts it again (a new input). */
  async toggle(restart = false): Promise<void> {
    if (this.session && !restart) return end(this.session);
    if (!liveReady()) return this.say('Live mode needs a cross-origin-isolated page: reload it (a normal reload; a hard reload skips the isolation).', true);
    await this.ready;
    const rec = this.recorder!;
    end();
    this.say('Starting…');
    let g: Awaited<ReturnType<typeof graph>> | null = null;
    try {
      g = await graph();
      const ctx = g.context, io = { context: ctx, position: () => this.position };
      let stop: () => void;
      if (rec.medium.kind === 'sample') {
        const input = (this.el.querySelector<HTMLSelectElement>('[data-card-input]')?.value ?? 'keys') as Input, src = await source(g, input);
        if (input !== 'mic') src.node.connect(g.master);
        const bridge = await graphInput(ctx, { channels: 2, frames: 131072 }), output = new GainNode(ctx);
        src.node.connect(bridge.node);
        output.connect(g.master);
        rec.attach({ ...io, input: bridge, output } as RecorderIo);
        stop = () => { rec.attach(null); src.stop(); bridge.close(); output.disconnect(); };
      } else {
        const medium = rec.medium as MidiMedium, from = this.el.querySelector<HTMLSelectElement>('[data-card-midi-in]')!.value, to = this.el.querySelector<HTMLSelectElement>('[data-card-midi-out]')!.value;
        const listen = (data: Uint8Array, time: number) => medium.receive(data, time);
        const input = from === DEMO_MIDI ? demoMidi(listen) : await openMidiInput(from, listen), sink = await openMidiOutput(to);
        const seen = this.el.querySelector<HTMLElement>('[data-midi-activity]');
        let count = 0;
        rec.attach({ ...io, send: (data: Uint8Array, time: number) => {
          sink.send(data, time);
          count++;
          if (seen) { seen.dataset.midiActivity = String(count); seen.textContent = `${count} sent, last ${describeMidi(data)}`; }
        } } as RecorderIo);
        stop = () => { rec.attach(null); input.stop(); sink.stop(); };
      }
      const session: Session = { card: this.path, mode: 'live', graph: g, stop };
      this.session = session;
      begin(session);
      this.say('Live: record, play, loop.');
    } catch (e) {
      if (g) void g.context.close().catch(() => undefined);
      this.say((e as Error).message, true);
    }
  }

  /** The page's session changed: the button says what it does, and a session that ended lets the recorder go. */
  sessionChanged(s: Session | null): void {
    const mine = s?.card === this.path ? s : null;
    if (!mine && this.session) { this.recorder?.attach(null); this.say('Stopped; the recording stays.'); }
    this.session = mine;
    if (mine) this.el.dataset.active = 'live';
    else delete this.el.dataset.active;
    this.live.setAttribute('aria-pressed', String(!!mine));
    this.live.querySelector('span')!.textContent = mine ? 'Stop live demo' : 'Live demo';
  }
}
