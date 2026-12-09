/** What every card shares: its buttons, status line, screen, download link and the session it runs. A card runs at
 * most one session (live or offline); starting one ends whatever else plays on the page. VERIFIED: e2e/docs.ts starts
 * every card's two modes one after the other and checks each session takes over and sounds. */
import { active, begin, end, graph, liveReady, output, recording, take, type Graph, type Input, type RecordingName, type Session } from './audio.ts';
import { waveform } from 'defuss-audio-processors/ui/draw';

declare const df$: ShadcnGlobal;

export interface ShadcnGlobal {
  (selector: string | Element | Document, root?: Element): { on(event: string, handler: (this: Element, e: Event) => void): unknown } & Element[];
  morph(target: Element, html: string): unknown;
  shadcn: {
    knob: { value(el: Element, value?: number): number; format(name: string, fn: (value: number, ctx: { unit: string }) => string): void };
    tacho: { value(el: Element, value?: number): number; tune(el: Element, frequency: number | null): unknown };
    envelope: { params(el: Element, params?: unknown): Record<string, unknown> | null; noteOn(el: Element): void; noteOff(el: Element): void; input(el: Element, level: number | null): number };
  };
}
export const shadcn = () => df$.shadcn;
export const query = (s: string | Element) => df$(s);
export const morph = (el: Element, html: string) => df$.morph(el, html);

/** Session starts on the page: a start that finishes after a later one began, on any card, is dropped, so a slow render
 * or a microphone take never takes over from what the visitor started since; a count per card missed starts on other
 * cards. VERIFIED: e2e/docs.ts starts an fft microphone take, then chorus live, and chorus stays the session. */
const starts = { count: 0 };
/** Drops every start still pending: its card has left the page (site/app.ts shows one card at a time). */
export function supersede(): void {
  starts.count++;
}
/** Seconds of microphone an analyzer records for Render. */
const TAKE_SECONDS = 5;

export abstract class Card {
  readonly el: HTMLElement;
  readonly path: string;
  readonly canvas: HTMLCanvasElement;
  readonly screenLabel: HTMLElement;
  readonly status: HTMLOutputElement;
  readonly result: HTMLElement;
  readonly download: HTMLAnchorElement;
  readonly liveButton: HTMLButtonElement;
  readonly offlineButton: HTMLButtonElement;
  session: Session | null = null;
  /** Resolves once the card's figures are bound (a module's view file loads on demand, src/ui/views.ts). */
  ready: Promise<void> = Promise.resolve();
  /** The header's place for the Live and Render buttons while the card plays, and the in screen's while it does not. */
  private readonly actions: HTMLElement;
  private readonly idleSlot: HTMLElement | null;
  private url: string | null = null;
  /** Bumped by every start, so a slow start that a newer one overtook ends itself. */

  constructor(el: HTMLElement) {
    this.el = el;
    this.path = el.dataset.path!;
    this.canvas = el.querySelector('.dap-screen:not([data-before]) canvas')!;
    this.screenLabel = el.querySelector('[data-screen-label]')!;
    this.status = el.querySelector('[data-status]')!;
    this.result = el.querySelector('[data-result]')!;
    this.download = el.querySelector('[data-action="download"]')!;
    this.liveButton = el.querySelector('[data-action="live"]')!;
    this.offlineButton = el.querySelector('[data-action="offline"]')!;
    this.actions = el.querySelector('.dap-card-actions')!;
    this.idleSlot = el.querySelector('[data-idle-actions]');
    this.placeButtons();
    this.liveButton.addEventListener('click', () => void this.toggle('live'));
    this.offlineButton.addEventListener('click', () => void this.toggle('offline'));
    this.picker = el.querySelector<HTMLSelectElement>('[data-card-input]');
    this.picker?.addEventListener('change', () => { if (this.session) void this.toggle(this.session.mode as 'live' | 'offline', true); });
  }

  private readonly picker: HTMLSelectElement | null;

  /** The card's input: its own picker's choice (the keys on a card without one, which hears no input). */
  input(): Input {
    return (this.picker?.value || 'keys') as Input;
  }

  /** True when the card can record a take from the microphone for Render (the analyzers). */
  private takes(): boolean {
    return !!this.picker?.querySelector('option[value="mic"]');
  }

  /** The input as channels for Render: the chosen recording, or a take recorded from the microphone now. */
  protected async channels(g: Graph): Promise<Float32Array[]> {
    const input = this.input();
    if (input !== 'mic') return (await recording(input as RecordingName)).channels;
    return take(g, TAKE_SECONDS, (left) => this.say(`Recording from the microphone… ${Math.ceil(left)} s`));
  }

  /** Starts a live session on `g` (the context is new and running). */
  protected abstract live(g: Graph): Promise<Omit<Session, 'card' | 'mode' | 'graph'>>;
  /** Renders offline and starts playing the result on `g`. */
  protected abstract offline(g: Graph): Promise<Omit<Session, 'card' | 'mode' | 'graph'>>;

  say(text: string, error = false): void {
    this.status.textContent = text;
    this.status.toggleAttribute('data-error', error);
  }

  /** Offers `channels` as a WAV download. */
  offer(channels: readonly Float32Array[], sampleRate: number, encode: (rate: number, c: readonly Float32Array[]) => Blob): void {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(encode(sampleRate, channels));
    this.download.href = this.url;
    this.download.hidden = false;
  }

  /** Starts `mode`, or stops a live run when the card runs one; `restart` starts it again instead (a new input or
   * option). */
  async toggle(mode: 'live' | 'offline', restart = false): Promise<void> {
    if (this.session?.mode === mode && mode === 'live' && !restart) return end(this.session);
    if (mode === 'live' && !liveReady()) return this.say('Live mode needs a cross-origin-isolated page: reload it (a normal reload; a hard reload skips the isolation).', true);
    const mic = this.input() === 'mic';
    if (mic && !navigator.mediaDevices) return this.say('No microphone access on this page.', true);
    if (mode === 'offline' && mic && !this.generates() && !this.takes()) return this.say('Render renders a recording: pick Keys, Groove, Voice or Plucks.', true);
    const generation = ++starts.count;
    end();
    this.say(mode === 'live' ? 'Starting…' : 'Rendering…');
    let g: Graph | null = null;
    try {
      g = await graph();
      const parts = mode === 'live' ? await this.live(g) : await this.offline(g);
      if (generation !== starts.count) throw new Error('superseded');
      const session: Session = { card: this.path, mode, graph: g, ...parts };
      this.session = session;
      begin(session);
    } catch (e) {
      if (g) void g.context.close().catch(() => undefined);
      if ((e as Error).message === 'superseded') return;
      console.warn(`${new Date().toISOString()} WARN card=${this.path} mode=${mode} error=${(e as Error).message}`);
      this.say((e as Error).message, true);
    }
  }

  /** True for cards whose offline render needs no recording (generators). */
  protected generates(): boolean {
    return false;
  }

  /** The page's session changed: mark the card when it is the one playing. */
  sessionChanged(s: Session | null): void {
    const mine = s?.card === this.path ? s : null;
    if (!mine && this.session) this.ended();
    this.session = mine;
    if (mine) this.el.dataset.active = mine.mode;
    else delete this.el.dataset.active;
    this.liveButton.setAttribute('aria-pressed', String(mine?.mode === 'live'));
    this.liveButton.querySelector('span')!.textContent = mine?.mode === 'live' ? 'Stop live demo' : 'Live demo';
    if (!mine) this.screenLabel.textContent = 'idle';
    this.placeButtons();
  }

  /** Idle, the buttons sit at the centre of the in screen, Live above Render, under the input pickers (requested
   * 2026-12-07); playing, all of them in the header, where Live stops the run, so the in screen shows the input. */
  private placeButtons(): void {
    if (!this.idleSlot) return;
    const idle = !this.session, target = idle ? this.idleSlot : this.actions;
    if (this.liveButton.parentElement === target) return;
    const pickers = [...this.el.querySelectorAll<HTMLElement>('.dap-card-input')];
    if (idle) target.append(...pickers, this.liveButton, this.offlineButton);
    else target.append(...pickers, this.offlineButton, this.liveButton);
  }

  /** Called once when the card's session ends. */
  protected ended(): void {}

  /** Draws a whole recording with the playhead of the session that plays it. */
  protected drawPlayback(channels: readonly Float32Array[], started: number, duration: number, marks: number[] = []): void {
    const s = active();
    const t = s ? (s.graph.context.currentTime - started) / duration : null;
    waveform(this.canvas, channels, t === null ? null : t % 1, marks);
  }
}

/** The master volume in dB, also for sessions already running. */
export function setVolume(db: number): void {
  output.volumeDb = db;
  const s = active();
  if (s) s.graph.master.gain.setTargetAtTime(10 ** (db / 20), s.graph.context.currentTime, 0.02);
}

/** RMS in dB of `n` samples of `x` ending at `at`. */
export function rmsDb(x: ArrayLike<number>, at: number, n: number): number {
  let s = 0, k = 0;
  for (let i = Math.max(0, at - n); i < Math.min(x.length, at); i++, k++) s += x[i]! * x[i]!;
  return k ? 10 * Math.log10(s / k + 1e-12) : -120;
}
