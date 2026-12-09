/** @jsxImportSource defuss */
/** The rig's module windows (plans/2026-12-08_21-49_hero-rig-workflow.md P2, requested 2026-12-08): each module node
 * gets its module's view, the one its card shows (src/ui ModuleView, with the module's own figures where it has a view
 * file) but without the input picker, rendered with defuss-query's morph into a defuss-shadcn window. The window opens
 * on a double click or the node's Details button and closes without stopping the audio; the view stays, so its
 * settings stay too, and the engine reads them when the rig starts.
 * Why a window per node, created closed when the view is first needed, rather than one window that swaps views: two
 * modules can then be open side by side, and shadcn initialises a view's knobs and charts once, as it enters the page.
 * VERIFIED: e2e/docs.ts opens the reverb's window with a double click and finds its knobs and no input picker. */
import { df$ } from 'defuss-query';
import { ModuleView } from 'defuss-audio-processors/ui/module-view';
import { bindModuleView, type ModuleViewBinding } from 'defuss-audio-processors/ui/bind';
import type { SetParam } from 'defuss-audio-processors/ui/pads';
import * as adaaSaturate from 'defuss-audio-processors/ui/effects/adaa_saturate';
import * as reverb from 'defuss-audio-processors/ui/effects/reverb';
import * as formantFilter from 'defuss-audio-processors/ui/filters/formant_filter';
import { processorAt } from '../demos.ts';
import type { NodeView } from './engine.ts';
import type { RigModule, RigNode } from './model.ts';

/** A module's own view file (src/ui/<group>/<module>.tsx): its figures and their binder. */
interface ViewFile {
  Figures?: (props: { id: string }) => JSX.Element;
  bind?: (root: HTMLElement, set: SetParam) => (params: Record<string, number>) => void;
}
const FILES: Record<string, ViewFile> = { 'effects/reverb': reverb, 'effects/adaa_saturate': adaaSaturate, 'filters/formant_filter': formantFilter };

interface Win {
  open(target: HTMLElement): void;
  close(target: HTMLElement): void;
  focus(target: HTMLElement): void;
  create(o: { title: string; content: Node; parent: HTMLElement; x?: number; y?: number; width: number | string; height?: number | string; focus?: boolean; flush?: boolean; id?: string }): HTMLDialogElement;
}
const win = () => (globalThis as unknown as { df$: { shadcn: { win: Win } } }).df$.shadcn.win;

interface RigView extends NodeView {
  binding: ModuleViewBinding;
  window: HTMLDialogElement;
}

export class RigViews {
  private readonly views = new Map<string, Promise<RigView>>();

  /** `host(id)` is where node `id`'s controls go; `initial(id)` are values the rig sets on a new view (the mixer's
   * slots from its cables). */
  constructor(
    private readonly desktop: HTMLElement,
    private readonly modules: ReadonlyMap<string, RigModule>,
    private readonly host: (id: string) => (name: string, value: number) => void,
    private readonly initial: (id: string) => Record<string, number>,
  ) {}

  /** Node `node`'s view, created (in a closed window) on first use. */
  view(node: RigNode): Promise<RigView> {
    let v = this.views.get(node.id);
    if (!v) {
      v = this.create(node);
      this.views.set(node.id, v);
      v.catch(() => this.views.delete(node.id));
    }
    return v;
  }

  /** Opens node `node`'s window in front, creating it on first use. */
  async open(node: RigNode): Promise<HTMLDialogElement> {
    const v = await this.view(node);
    win().open(v.window);
    win().focus(v.window);
    return v.window;
  }

  /** Closes the window of a node that left the rig; its view stays for an undo that brings the node back. */
  async closed(id: string): Promise<void> {
    const v = await this.views.get(id)?.catch(() => null);
    if (v?.window.open) win().close(v.window);
  }

  /** Sets controls of node `id`'s view, if it has one yet, as the user would (its host hears them). */
  async set(id: string, values: Record<string, number>): Promise<void> {
    const v = await this.views.get(id)?.catch(() => null);
    if (v) for (const [name, value] of Object.entries(values)) if (v.binding.params()[name] !== value) v.binding.setValue(name, value);
  }

  /** The title of node `id`'s window follows the node's. */
  async retitle(node: RigNode): Promise<void> {
    const v = await this.views.get(node.id)?.catch(() => null);
    const title = v?.window.querySelector('.window-title');
    if (title && title.textContent !== node.title) title.textContent = node.title;
  }

  private async create(node: RigNode): Promise<RigView> {
    const mod = this.modules.get(node.type);
    if (!mod) throw new Error(`${node.type}: not a rig module`);
    const { spec } = await processorAt(node.type), file = FILES[node.type] ?? {}, id = `rig-${node.id}`;
    const el = document.createElement('div');
    el.className = 'dap-rig-view';
    el.dataset.node = node.id;
    // the card's view, less its input picker: a rig node hears its cables
    const effect = mod.kind !== 'mix';
    df$(el).morph(<ModuleView spec={spec} id={id} kind={mod.kind} power={effect} match={effect} pair={effect} extras={file.Figures?.({ id })} />);
    const send = this.host(node.id);
    const binding = bindModuleView(el, { set: send, send }, { pad: file.bind });
    // below the page's header, each new window a step down and right of the one before
    const step = 28 * (this.views.size - 1);
    const window = win().create({ title: node.title, content: el, parent: this.desktop, x: 24 + step, y: 104 + step, width: 'min(46rem, calc(100vw - 2rem))', height: 'min(40rem, calc(100vh - 8rem))', focus: false, flush: true, id: `dap-win-${node.id}` });
    window.classList.add('dap-rig-window');
    // the module's own picture in the title bar, as its card has it
    window.querySelector('.window-title')?.before(Object.assign(document.createElement('span'), { className: 'window-icon dap-rig-window-icon', innerHTML: mod.icon }));
    win().close(window);
    for (const [name, value] of Object.entries(this.initial(node.id))) binding.setValue(name, value);
    const capacity = () => { const input = el.querySelector<HTMLInputElement>('[data-capacity] input'); return input && Number(input.value) > 0 ? Number(input.value) : undefined; };
    return { el, binding, window, params: () => binding.params(), capacity };
  }
}
