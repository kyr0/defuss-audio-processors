/** What every card shares: its buttons, status line, screen, download link and the session it runs. A card runs at
 * most one session (live or offline); starting one ends whatever else plays on the page. VERIFIED: e2e/docs.ts starts
 * every card's two modes one after the other and checks each session takes over and sounds. */
import { active, begin, end, graph, liveReady, output, type Graph, type Input, type Session } from './audio.ts';
import { waveform } from './draw.ts';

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

/** The selected input, as the transport shows it. */
export const selection = { input: 'keys' as Input };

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
  private url: string | null = null;
  /** Bumped by every start, so a slow start that a newer one overtook ends itself. */
  private generation = 0;

  constructor(el: HTMLElement) {
    this.el = el;
    this.path = el.dataset.path!;
    this.canvas = el.querySelector('canvas')!;
    this.screenLabel = el.querySelector('[data-screen-label]')!;
    this.status = el.querySelector('[data-status]')!;
    this.result = el.querySelector('[data-result]')!;
    this.download = el.querySelector('[data-action="download"]')!;
    this.liveButton = el.querySelector('[data-action="live"]')!;
    this.offlineButton = el.querySelector('[data-action="offline"]')!;
    this.liveButton.addEventListener('click', () => void this.toggle('live'));
    this.offlineButton.addEventListener('click', () => void this.toggle('offline'));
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
    if (mode === 'live' && !liveReady()) return this.say('Live mode needs a cross-origin-isolated page; reload it once.', true);
    if (mode === 'live' && selection.input === 'mic' && !navigator.mediaDevices) return this.say('No microphone access on this page.', true);
    if (mode === 'offline' && selection.input === 'mic' && !this.generates()) return this.say('Offline mode renders a recording: pick Keys, Groove or Voice.', true);
    const generation = ++this.generation;
    end();
    this.say(mode === 'live' ? 'Starting…' : 'Rendering…');
    let g: Graph | null = null;
    try {
      g = await graph();
      const parts = mode === 'live' ? await this.live(g) : await this.offline(g);
      if (generation !== this.generation) throw new Error('superseded');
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
    this.liveButton.querySelector('span')!.textContent = mine?.mode === 'live' ? 'Stop live' : 'Live';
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
