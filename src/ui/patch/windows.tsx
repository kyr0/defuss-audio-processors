/** @jsxImportSource defuss */
/** A patch's module windows (plans/2026-12-09_02-10_patch-components-param-cables.md, moved from site/rig on
 * 2026-12-09): each module node gets its module's view, the one the docs cards show (ModuleView with the module's own
 * figures, from its view file in views.ts) but without an input picker, rendered with defuss-query's morph into a
 * defuss-shadcn window. The window opens on a double click or the node's Details button and closes without stopping
 * the audio; the view stays, so its settings stay too, and the engine reads them when the patch starts.
 * Why a window per node, created closed when the view is first needed, rather than one window that swaps views: two
 * modules can then be open side by side, and shadcn initialises a view's knobs and charts once, as it enters the page.
 * VERIFIED: e2e/docs.ts opens the hero patch's reverb window with a double click and finds its knobs and no input
 * picker, and the equalizer's with its measured response and band tabs. */
import { df$ } from 'defuss-query';
import { bindModuleView, sequenceOf, type ModuleViewBinding } from '../bind.ts';
import { ModuleView } from '../module-view.tsx';
import { VIEWS, type ViewFile } from '../views.ts';
import type { NodeView } from './engine.ts';
import type { PatchModule, PatchNode } from './model.ts';

interface Win {
  open(target: HTMLElement): void;
  close(target: HTMLElement): void;
  focus(target: HTMLElement): void;
  create(o: { title: string; content: Node; parent: HTMLElement; x?: number; y?: number; width: number | string; height?: number | string; focus?: boolean; flush?: boolean; id?: string }): HTMLDialogElement;
}
const win = () => (globalThis as unknown as { df$: { shadcn: { win: Win } } }).df$.shadcn.win;
const shadcnKnob = () => (globalThis as { df$?: { shadcn?: { knob?: { value(el: Element, v: number): void } } } }).df$?.shadcn?.knob;

export interface ModuleWindow extends NodeView {
  binding: ModuleViewBinding;
  window: HTMLDialogElement;
}

/** A module node's settings as a saved patch keeps them in its data. */
export interface NodeSettings {
  params: Record<string, number>;
  power?: boolean;
  match?: boolean;
  /** An analysis tool's options (data-option), by name. */
  options?: Record<string, string>;
}

export interface PatchWindowsOptions {
  /** Where the windows go: a defuss-shadcn window desktop. */
  desktop: HTMLElement;
  modules: ReadonlyMap<string, PatchModule>;
  /** Hears node `id`'s controls. */
  host(id: string): (name: string, value: number) => void;
  /** Values the patch sets on a new view (the mixer's slots from its cables). */
  initial?(id: string): Record<string, number>;
  /** Where the first window opens, below an app's header (default 24, 104); each next one a step down and right. */
  origin?: { x: number; y: number };
  /** Fills in the `<i data-lucide>` icons of a new view (the app's lucide). */
  icons?(): void;
}

/** The file a module's view comes from: its processor (or an analysis tool's live analysis) and its figures. */
export async function viewFile(path: string): Promise<ViewFile> {
  const file = await VIEWS[path]?.();
  if (!file?.processor && !file?.live && !file?.recorder && !file?.monitor) throw new Error(`${path}: no module view`);
  return file;
}

/** The value of an option control: a switch's '1' or '', else its value. */
const optionValue = (input: HTMLInputElement | HTMLSelectElement) => (input instanceof HTMLInputElement && input.type === 'checkbox' ? (input.checked ? '1' : '') : input.value);

export class PatchWindows {
  private readonly views = new Map<string, Promise<ModuleWindow>>();

  constructor(private readonly o: PatchWindowsOptions) {}

  /** Node `node`'s view, created (in a closed window) on first use. */
  view(node: PatchNode): Promise<ModuleWindow> {
    let v = this.views.get(node.id);
    if (!v) {
      v = this.create(node);
      this.views.set(node.id, v);
      v.catch(() => this.views.delete(node.id));
    }
    return v;
  }

  /** Opens node `node`'s window in front, creating it on first use. */
  async open(node: PatchNode): Promise<HTMLDialogElement> {
    const v = await this.view(node);
    win().open(v.window);
    win().focus(v.window);
    return v.window;
  }

  /** Closes the window of a node that left the patch; its view stays for an undo that brings the node back. */
  async closed(id: string): Promise<void> {
    const v = await this.views.get(id)?.catch(() => null);
    if (v?.window.open) win().close(v.window);
  }

  /** Closes and forgets every window, for another patch. */
  async clear(): Promise<void> {
    const all = await Promise.all([...this.views.values()].map((v) => v.catch(() => null)));
    this.views.clear();
    for (const v of all) v?.window.remove();
  }

  /** Sets controls of node `id`'s view, if it has one yet, as the user would (its host hears them). */
  async set(id: string, values: Record<string, number>): Promise<void> {
    const v = await this.views.get(id)?.catch(() => null);
    if (v) for (const [name, value] of Object.entries(values)) if (v.binding.params()[name] !== value) v.binding.setValue(name, value);
  }

  /** What node `id`'s view is set to, for a saved patch: its parameters and its switches; null before it has a view
   * (its node keeps the settings it was loaded with). */
  async settings(id: string): Promise<NodeSettings | null> {
    const v = await this.views.get(id)?.catch(() => null);
    if (!v) return null;
    const power = v.el.querySelector<HTMLInputElement>('[data-power]'), match = v.el.querySelector<HTMLInputElement>('[data-match]');
    const options = [...v.el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-option]')].map((o) => [o.dataset.option!, optionValue(o)] as const);
    return { params: v.binding.params(), ...(power ? { power: power.checked } : {}), ...(match ? { match: match.checked } : {}), ...(options.length ? { options: Object.fromEntries(options) } : {}) };
  }

  /** The title of node `id`'s window follows the node's. */
  async retitle(node: PatchNode): Promise<void> {
    const v = await this.views.get(node.id)?.catch(() => null);
    const title = v?.window.querySelector('.window-title');
    if (title && title.textContent !== node.title) title.textContent = node.title;
  }

  private async create(node: PatchNode): Promise<ModuleWindow> {
    const mod = this.o.modules.get(node.type);
    if (!mod) throw new Error(`${node.type}: not a module of this patch`);
    const file = await viewFile(node.type), spec = file.processor?.spec ?? file.spec, id = `patch-${node.id}`;
    const el = document.createElement('div');
    el.className = 'dap-rig-view';
    el.dataset.node = node.id;
    // the module's path, which an app's styles for its view key on
    el.dataset.path = node.type;
    // the card's view, less its input picker: a node hears its cables. An effect switches and matches its output; a
    // mixer has nothing to switch to, and a modulator's output is a control signal.
    // An analyzer shows its figures (a tool also its options, its screen's analysis and its result panel) and a status
    // line for what it reports.
    const effect = mod.kind === 'effect' || mod.kind === 'keyed';
    // A recorder and the MIDI transformer draw their own charts in their figures.
    df$(el).morph(<ModuleView spec={spec} id={id} kind={mod.kind} power={effect} match={effect} pair={effect} extras={file.Figures?.({ id })} rack={spec ? undefined : file.Controls?.({ id }) ?? ''} screens={!file.recorder && !file.monitor} />);
    if (mod.kind === 'analyzer') {
      const status = document.createElement('output');
      status.className = 'dap-status';
      status.dataset.status = '';
      status.setAttribute('aria-live', 'polite');
      el.append(status);
    }
    const send = this.o.host(node.id);
    const binding = bindModuleView(el, { set: send, send }, { pad: file.bind });
    const step = 28 * (this.views.size - 1), { x, y } = this.o.origin ?? { x: 24, y: 104 };
    const window = win().create({ title: node.title, content: el, parent: this.o.desktop, x: x + step, y: y + step, width: 'min(46rem, calc(100vw - 2rem))', focus: false, flush: true, id: `dap-win-${node.id}` });
    window.classList.add('dap-rig-window');
    // the module's own picture in the title bar, as its card has it
    window.querySelector('.window-title')?.before(Object.assign(document.createElement('span'), { className: 'window-icon dap-rig-window-icon', innerHTML: mod.icon }));
    win().close(window);
    // the settings the node was saved with, then the ones the patch sets (the mixer's slots)
    const saved = node.data as Partial<NodeSettings>;
    for (const [name, value] of Object.entries({ ...saved.params, ...this.o.initial?.(node.id) })) if (spec?.params.some((p) => p.name === name) && Number.isFinite(value)) binding.setValue(name, value);
    for (const [name, value] of Object.entries(saved.options ?? {})) {
      const input = el.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-option="${CSS.escape(name)}"]`), knob = input?.closest('.knob');
      if (!input || typeof value !== 'string') continue;
      if (input instanceof HTMLInputElement && input.type === 'checkbox') input.checked = value === '1';
      else if (knob) shadcnKnob()?.value(knob, Number(value));
      else input.value = value;
      // a view that keeps more than a value in an option (the volume shaper's curve) reads it back now
      input.dispatchEvent(new Event('dap-restore'));
    }
    for (const key of ['power', 'match'] as const) {
      const box = el.querySelector<HTMLInputElement>(`[data-${key}]`);
      if (box && typeof saved[key] === 'boolean') box.checked = saved[key];
    }
    const recorder = file.recorder?.(el), monitor = file.monitor?.(el);
    if (recorder) this.o.icons?.();
    const capacity = () => { const input = el.querySelector<HTMLInputElement>('[data-capacity] input'); return input && Number(input.value) > 0 ? Number(input.value) : undefined; };
    return {
      el, binding, window, params: () => binding.params(), capacity, sequence: () => sequenceOf(el),
      ...(file.reading ? { reading: (values: readonly number[]) => file.reading!(el, values) } : {}),
      ...(file.live ? { live: file.live } : {}),
      ...(recorder ? { recorder } : {}),
      ...(monitor ? { monitor } : {}),
      ...(file.spec && !file.processor ? { spec: file.spec } : {}),
    };
  }
}
