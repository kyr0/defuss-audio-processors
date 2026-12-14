/** A patch editor's behaviour (plans/2026-12-09_02-10_patch-components-param-cables.md, requested 2026-12-08 and
 * 2026-12-09; moved from site/rig so an app such as a DAW can use it): defuss-shadcn's workflow editor with the
 * patch's node types, its audio (an engine the app starts), the module windows (windows.tsx), parameter cables with
 * their targets and amounts, the input select with the remembered device (devices.ts), and the patches panel: save
 * under a name (store.ts), open, delete, export a file and import one (format.ts). Every committed edit is checked
 * (model.validate) and turned into operations (model.diff), which the windows and, while the patch plays, the engine
 * apply. The canvas's gestures (requested 2026-12-09): a right click opens defuss-shadcn's context menu (the palette,
 * which adds where it was opened; Details and Delete on a module; Delete on a cable), a double click on a cable or a
 * cable pulled off its input into the void removes it, and full screen lays the editor over the page.
 * Why the workflow's own palette, history and connection checks rather than an editor of our own: the component
 * already refuses cycles and mismatched port types, undoes, zooms, and adds from a searchable palette; the patch only
 * adds audio.
 * VERIFIED: e2e/docs.ts drives the hero's patch through every control here. */
import { cableParams } from '../controls.tsx';
import { DEFAULT_INPUT, inputDevices, isDevice, type InputChoice, type RememberedInput } from './devices.ts';
import { describeMidi, isMidiDevice, midiInputs, midiOutputs, NO_MIDI, type MidiChoice } from './midi.ts';
import type { NodeView, PatchEngine } from './engine.ts';
import { PATCH_EXTENSION, readPatch, writePatch } from './format.ts';
import { RACK_EXTENSION, writeRackFile } from '../../rack-file.ts';
import type { ProcessorSpec } from '../../spec.ts';
import { patchToRack } from './to-rack.ts';
import {
  cableLabel, diff, heightFor, INPUT, INPUT_PORTS, isParamCable, MIDI_INPUT, MIDI_INPUT_PORTS, MIDI_OUTPUT, MIDI_OUTPUT_PORTS, mixSlots, modulePorts, OUTPUT, OUTPUT_PORTS, validate, VALUE_SOURCES,
  type ParamTarget, type PatchDoc, type PatchEdge, type PatchModule, type PatchNode, type PatchPort,
} from './model.ts';
import { opfsPatches, type PatchStore } from './store.ts';
import { PatchWindows, viewFile } from './windows.tsx';

interface NodeContext { updateData(data: Record<string, unknown>): void }
interface NodeType {
  type: string; label: string; category?: string; color?: string; ports: PatchPort[]; width?: number; height?: number;
  mount(host: HTMLElement, node: PatchNode, context: NodeContext): { update(node: PatchNode): void; destroy(): void };
}
interface Workflow {
  register(target: HTMLElement, type: NodeType): void;
  registerEdge(target: HTMLElement, type: { type: string; color?: string; dash?: 'solid' | 'dashed' | 'dotted' }): void;
  setEdge(target: HTMLElement, id: string, patch: Partial<PatchEdge>): boolean;
  select(target: HTMLElement, nodes: string[], edge?: string): void;
  load(target: HTMLElement, doc: PatchDoc): void;
  export(target: HTMLElement): PatchDoc;
  undo(target: HTMLElement): void;
  fit(target: HTMLElement): void;
  addNode(target: HTMLElement, type: string, at?: Point): string | undefined;
  commit(target: HTMLElement, label: string, patches: { kind: 'edges'; id: string }[]): void;
  camera(target: HTMLElement): Point & { zoom: number };
  action(target: HTMLElement, name: string): void;
}
interface Point { x: number; y: number }
/** What the workflow's canvas knows and defuss-shadcn 0.10.2 does not publish: its cable hit test (the one its clicks
 * select a cable with) and the cable a drag pulls off an input (`connection.replaceId`). Without them a right click
 * finds no cable, a double click fits the view and a pulled cable stays. */
interface Canvas {
  renderer?: { hit?(world: Point, tolerance: number): Promise<string | null | undefined> };
  connection?: { replaceId?: string };
}
const canvasOf = (flow: HTMLElement) => (flow as HTMLElement & { _workflow?: { canvas?: Canvas } })._workflow?.canvas;
const workflow = () => (globalThis as unknown as { df$: { shadcn: { workflow: Workflow } } }).df$.shadcn.workflow;
const isIo = (n: PatchNode | undefined) => n?.type === INPUT || n?.type === OUTPUT;
/** The input and the output move like the modules (requested 2026-12-09); the workflow's lock would also hold them in
 * place, so a patch that locked them (saved before then) opens with them free. */
const movable = (d: PatchDoc): PatchDoc => ({ ...d, nodes: d.nodes.map((n) => (n.locked && isIo(n) ? { ...n, locked: false } : n)) });
/** The knobs a new parameter cable takes first, in this order. */
const AUDIBLE = ['cutoff', 'drive', 'wet', 'mix'];
/** The parameters a value source's new cable plays: a note, portamento's target, the sample source's transpose. */
const PITCHES = ['note', 'target', 'transpose'];

export interface PatchEditorOptions {
  /** The editor's markup (PatchEditorView). */
  root: HTMLElement;
  /** Where the module windows go: a defuss-shadcn window desktop. */
  desktop: HTMLElement;
  modules: readonly PatchModule[];
  doc: PatchDoc;
  /** Input choices of the app's own, after the devices (its recordings). */
  sources?: readonly InputChoice[];
  /** Starts the patch's audio in the app (PatchEngine.start with the app's context and sources). */
  play(doc: PatchDoc, view: (id: string) => Promise<NodeView>): Promise<PatchEngine>;
  /** Stops it; the app may close its context. */
  stop(engine: PatchEngine): void;
  /** Fills in the `<i data-lucide>` icons the editor adds (the app's lucide). */
  icons?(): void;
  /** Where patches are saved (default: the browser's origin private file system). */
  store?(): Promise<PatchStore>;
  /** The input the user chose last, set on every choice. */
  remembered?: RememberedInput;
  /** Where the first module window opens. */
  windowOrigin?: { x: number; y: number };
  /** MIDI sources of the app's own, after "No MIDI input" (a demo), which PatchHost.midiSource opens. */
  midiSources?: readonly MidiChoice[];
  /** The MIDI input and output the user chose last, set on every choice. */
  rememberedMidi?: { input?: RememberedInput; output?: RememberedInput };
}

export interface PatchEditor {
  readonly element: HTMLElement;
  /** The patch as it is now, each module's view settings included (what Save and Export write). */
  snapshot(): Promise<PatchDoc>;
  /** Replaces the patch (Open and Import); a playing patch restarts on it. */
  load(doc: PatchDoc, title?: string): Promise<void>;
  /** Opens node `id`'s window. */
  details(id: string): Promise<void>;
  /** Lists the input devices again, keeping each input node's choice (names appear once the microphone is allowed). */
  refreshInputs(): Promise<void>;
  /** The app ended the audio (another session took over). */
  ended(): void;
  readonly engine: PatchEngine | null;
  say(text: string): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, data: Record<string, string> = {}): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  const d: DOMStringMap = e.dataset;
  for (const [k, v] of Object.entries(data)) d[k] = v;
  return e;
}
const iconEl = (name: string) => { const i = document.createElement('i'); i.dataset.lucide = name; i.setAttribute('aria-hidden', 'true'); return i; };
const button = (text: string, icon: string | null, data: Record<string, string>, variant = 'outline', title = '') => {
  const b = el('button', { type: 'button', className: 'btn', title }, { variant, size: 'sm', ...data });
  if (icon) b.append(iconEl(icon), ` ${text}`);
  else b.textContent = text;
  return b;
};

export function mountPatch(o: PatchEditorOptions): PatchEditor {
  const { root } = o, flow = root.querySelector<HTMLElement>('.workflow')!, W = workflow();
  const play = root.querySelector<HTMLButtonElement>('[data-rig-play]')!, status = root.querySelector<HTMLElement>('[data-rig-status]')!;
  const titleEl = root.querySelector<HTMLElement>('[data-patch-title]');
  const modules = new Map(o.modules.map((m) => [m.path, m]));
  const icons = () => queueMicrotask(() => o.icons?.());
  let doc: PatchDoc = movable(o.doc), engine: PatchEngine | null = null, loading = false, title = o.doc.title;
  const say = (text: string) => { status.textContent = text; };
  const nodeOf = (id: string) => doc.nodes.find((n) => n.id === id);
  const kindOf = (id: string) => modules.get(nodeOf(id)?.type ?? '')?.kind;

  const windows = new PatchWindows({
    desktop: o.desktop, modules, origin: o.windowOrigin,
    host: (id) => (name, value) => engine?.set(id, name, value),
    initial: (id) => (kindOf(id) === 'mix' ? mixSlots(doc, id) : {}),
    icons: () => icons(),
  });
  const details = async (id: string) => { const n = nodeOf(id); if (n && modules.has(n.type)) await windows.open(n).then(() => undefined, (e: Error) => say(`Could not open ${n.title}: ${e.message}`)); };

  // A module's card: its picture and Details; a double click on the card opens its window too.
  for (const m of modules.values()) {
    const ports = modulePorts(m.kind);
    W.register(flow, {
      type: m.path, label: m.label, category: m.group, color: m.kind === 'mix' || m.kind === 'producer' ? 'chart-3' : m.kind === 'modulator' || m.kind === 'follower' || m.kind === 'triggered' || m.kind === 'sequencer' || m.kind === 'midi-transformer' ? 'chart-4' : m.kind === 'meter' || m.kind === 'analyzer' ? 'chart-5' : m.group === 'Filters' ? 'chart-2' : 'chart-1',
      ports, width: 190, height: heightFor(ports),
      mount(host, node) {
        let id = node.id;
        host.classList.add('dap-rig-node');
        host.innerHTML = m.icon;
        const b = button('Details', 'sliders-horizontal', { rigDetails: '' }, 'outline', 'Open the module\'s controls (or double-click the card)');
        b.addEventListener('click', () => void details(id));
        host.append(b);
        icons();
        return { update: (n) => { id = n.id; }, destroy: () => undefined };
      },
    });
  }
  // Parameter cables draw dashed in the modulators' color.
  W.registerEdge(flow, { type: 'param', color: 'chart-4', dash: 'dashed' });

  // The input: a microphone with the input select. Its source is node data, so a change is an edit like any other.
  const inputs = new Set<() => Promise<void>>();
  W.register(flow, {
    type: INPUT, label: 'Input', ports: INPUT_PORTS, width: 190, height: heightFor(INPUT_PORTS) + 10,
    mount(host, node, context) {
      host.classList.add('dap-rig-node', 'dap-rig-io');
      const select = el('select', { className: 'select' }, { size: 'sm', rigSource: '' });
      select.setAttribute('aria-label', 'Patch input');
      const fill = async (value: string) => {
        const choices = [...await inputDevices(), ...(o.sources ?? [])];
        // a remembered device the browser does not list yet (before the microphone is allowed) stays chosen
        if (!choices.some((c) => c.value === value) && isDevice(value)) choices.splice(1, 0, { value, label: 'Last used input' });
        select.replaceChildren(...choices.map((c) => el('option', { value: c.value, textContent: c.label })));
        select.value = choices.some((c) => c.value === value) ? value : DEFAULT_INPUT;
      };
      const refresh = () => fill(select.value || String(node.data.source ?? DEFAULT_INPUT));
      void fill(String(node.data.source ?? DEFAULT_INPUT));
      select.addEventListener('change', () => { o.remembered?.set(select.value); context.updateData({ source: select.value }); });
      inputs.add(refresh);
      const onDevices = () => void refresh();
      navigator.mediaDevices?.addEventListener?.('devicechange', onDevices);
      host.append(iconEl('mic'), select);
      host.querySelector('i')!.className = 'dap-rig-glyph dap-rig-io-glyph';
      icons();
      return {
        update: (n) => { const v = String(n.data.source ?? DEFAULT_INPUT); if (select.value !== v) void fill(v); },
        destroy: () => { inputs.delete(refresh); navigator.mediaDevices?.removeEventListener?.('devicechange', onDevices); },
      };
    },
  });
  // The MIDI input and output: a device select each (the devices are listed once the select is used, which asks for
  // MIDI access), the app's own sources on the input, and on the output what it has sent.
  const midiSelect = (host: HTMLElement, context: NodeContext, key: string, list: () => Promise<MidiChoice[]>, initial: MidiChoice[], remembered: RememberedInput | undefined, value: string, label: string) => {
    const select = el('select', { className: 'select' }, { size: 'sm', [key === 'source' ? 'midiSource' : 'midiDevice']: '' });
    select.setAttribute('aria-label', label);
    const fill = (choices: MidiChoice[], v: string) => {
      if (!choices.some((c) => c.value === v) && isMidiDevice(v)) choices = [...choices, { value: v, label: 'Last used device' }];
      select.replaceChildren(...choices.map((c) => el('option', { value: c.value, textContent: c.label })));
      select.value = choices.some((c) => c.value === v) ? v : NO_MIDI;
    };
    fill(initial, value);
    let listed = false;
    const listDevices = () => { if (listed) return; listed = true; void list().then((devices) => fill([...devices.slice(0, 1), ...initial.slice(1), ...devices.slice(1)], select.value)); };
    select.addEventListener('pointerdown', listDevices);
    select.addEventListener('focus', listDevices);
    select.addEventListener('change', () => { remembered?.set(select.value); context.updateData({ [key]: select.value }); });
    host.append(select);
    return { update: (v: string) => { if (select.value !== v) fill([...select.options].map((o) => ({ value: o.value, label: o.textContent ?? '' })), v); } };
  };
  W.register(flow, {
    type: MIDI_INPUT, label: 'MIDI input', category: 'MIDI', ports: MIDI_INPUT_PORTS, width: 210, height: heightFor(MIDI_INPUT_PORTS) + 10,
    mount(host, node, context) {
      host.classList.add('dap-rig-node', 'dap-rig-io');
      const glyph = iconEl('keyboard-music');
      glyph.className = 'dap-rig-glyph dap-rig-io-glyph';
      host.append(glyph);
      const s = midiSelect(host, context, 'source', midiInputs, [{ value: NO_MIDI, label: 'No MIDI input' }, ...(o.midiSources ?? [])], o.rememberedMidi?.input, String(node.data.source ?? NO_MIDI), 'MIDI input');
      icons();
      return { update: (n) => s.update(String(n.data.source ?? NO_MIDI)), destroy: () => undefined };
    },
  });
  const activity = new Map<string, (data: Uint8Array) => void>();
  W.register(flow, {
    type: MIDI_OUTPUT, label: 'MIDI output', category: 'MIDI', ports: MIDI_OUTPUT_PORTS, width: 210, height: heightFor(MIDI_OUTPUT_PORTS) + 10,
    mount(host, node, context) {
      let id = node.id, count = 0;
      host.classList.add('dap-rig-node', 'dap-rig-io', 'dap-rig-midi-out');
      const glyph = iconEl('piano');
      glyph.className = 'dap-rig-glyph dap-rig-io-glyph';
      host.append(glyph);
      const s = midiSelect(host, context, 'device', midiOutputs, [{ value: NO_MIDI, label: 'No MIDI output' }], o.rememberedMidi?.output, String(node.data.device ?? NO_MIDI), 'MIDI output');
      // what it has sent: a count beside the select, the last message in its tooltip
      const seen = el('output', { className: 'badge dap-rig-midi-activity', textContent: '0', title: 'Nothing sent yet' }, { midiActivity: '0', variant: 'outline' });
      seen.setAttribute('aria-label', 'Messages sent');
      host.append(seen);
      const show = (data: Uint8Array) => { count++; seen.dataset.midiActivity = seen.textContent = String(count); seen.title = `${count} sent, last ${describeMidi(data)}`; };
      activity.set(id, show);
      icons();
      return {
        update: (n) => { activity.delete(id); id = n.id; activity.set(id, show); s.update(String(n.data.device ?? NO_MIDI)); },
        destroy: () => activity.delete(id),
      };
    },
  });
  // The output: the speakers; a click mutes and unmutes.
  W.register(flow, {
    type: OUTPUT, label: 'Output', ports: OUTPUT_PORTS, width: 190, height: heightFor(OUTPUT_PORTS) + 10,
    mount(host, node, context) {
      host.classList.add('dap-rig-node', 'dap-rig-io');
      const b = el('button', { type: 'button', className: 'btn dap-rig-mute' }, { variant: 'outline', size: 'sm', rigMute: '' });
      let muted = !!node.data.muted;
      const draw = () => {
        const i = iconEl(muted ? 'volume-x' : 'volume-2');
        i.className = 'dap-rig-glyph dap-rig-io-glyph';
        b.replaceChildren(i, muted ? ' Muted' : ' Speakers');
        b.setAttribute('aria-pressed', String(muted));
        b.title = muted ? 'Unmute the patch' : 'Mute the patch';
        icons();
      };
      draw();
      b.addEventListener('click', () => { muted = !muted; draw(); context.updateData({ muted }); });
      host.append(b);
      return { update: (n) => { muted = !!n.data.muted; draw(); }, destroy: () => undefined };
    },
  });

  W.load(flow, doc);
  // The palette (the workflow's outlet, a popover) opens under Add module and closes once it added one.
  const palette = root.querySelector<HTMLElement>('[data-workflow-outlet="palette"]')!, add = root.querySelector<HTMLElement>('[data-rig-add]')!;
  const below = (panel: HTMLElement, anchor: HTMLElement) => {
    const r = anchor.getBoundingClientRect(), top = Math.max(8, Math.min(r.bottom + 6, innerHeight - 220));
    panel.style.top = `${top}px`;
    panel.style.left = `${Math.max(8, Math.min(r.left, innerWidth - panel.getBoundingClientRect().width - 8))}px`;
    panel.style.maxHeight = `${Math.max(200, innerHeight - top - 12)}px`;
  };
  // placed before it opens, and again once open, when its width is known and it can be kept inside the window
  const place = (panel: HTMLElement, anchor: () => HTMLElement) => {
    panel.addEventListener('beforetoggle', (e) => { if ((e as ToggleEvent).newState === 'open') below(panel, anchor()); });
    panel.addEventListener('toggle', (e) => { if ((e as ToggleEvent).newState === 'open') below(panel, anchor()); });
  };
  place(palette, () => add);
  // A double click on a module's card opens its window. The editor's own handler only enters subworkflows (a patch has
  // none); a dblclick of a captured pointer targets the editor itself, and then the press has selected the node.
  flow.addEventListener('dblclick', (e) => {
    const target = e.target as HTMLElement;
    if (target.closest('input, select, button, textarea')) return;
    const id = target.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId ?? (target === flow ? flow.dataset.selected?.split(' ')[0] : undefined);
    if (id) void details(id);
  });

  // --- parameter cables: a new one targets the module's first free knob; a selected one shows its targets
  const cablePanel = root.querySelector<HTMLElement>('[data-patch-cable]')!, rows = cablePanel.querySelector<HTMLElement>('[data-patch-cable-rows]')!;
  let shownCable: string | null = null;
  const knobsOf = async (nodeId: string) => {
    const n = nodeOf(nodeId), m = n && modules.get(n.type);
    if (!m) return [];
    const file = await viewFile(n.type), spec = file.processor?.spec ?? file.spec;
    return spec ? cableParams(spec, m.kind) : [];
  };
  const edgeOf = (id: string) => doc.edges.find((e) => e.id === id);
  const commitTargets = (edge: PatchEdge, targets: ParamTarget[]) => W.setEdge(flow, edge.id, { type: 'param', data: { targets }, label: cableLabel(targets) });
  const preview = (edge: PatchEdge, targets: ParamTarget[]) => {
    if (!engine?.playing) return;
    const moved = { ...edge, data: { targets } };
    void engine.apply({ ...doc, edges: doc.edges.map((e) => (e.id === edge.id ? moved : e)) }, [{ op: 'retarget', edge: moved }]);
  };
  const showCable = async (id: string | null) => {
    const edge = id ? edgeOf(id) : undefined;
    if (!edge || !isParamCable(doc, edge)) { shownCable = null; cablePanel.hidden = true; return; }
    shownCable = id;
    const knobs = await knobsOf(edge.target.node), targets = [...(edge.data?.targets ?? [])];
    if (shownCable !== id) return;
    cablePanel.querySelector('[data-patch-cable-title]')!.textContent = `${nodeOf(edge.source.node)?.title} to ${nodeOf(edge.target.node)?.title}`;
    rows.replaceChildren(...targets.map((t, k) => {
      const row = el('div', { className: 'dap-patch-cable-row' });
      const param = el('select', { className: 'select' }, { size: 'sm', cableParam: '' });
      param.setAttribute('aria-label', 'Parameter');
      param.append(...knobs.map((p) => el('option', { value: p.name, textContent: p.name, selected: p.name === t.param })));
      const amount = el('input', { className: 'slider', type: 'range', min: '-100', max: '100', step: '1', value: String(Math.round(t.amount * 100)) }, { cableAmount: '' });
      amount.setAttribute('aria-label', `Amount of ${t.param}`);
      const readout = el('output', { className: 'dap-patch-cable-amount', textContent: `${Math.round(t.amount * 100)}%` });
      const remove = button('', 'x', { cableRemove: '' }, 'ghost', 'Remove this parameter');
      remove.dataset.size = 'icon-sm';
      remove.setAttribute('aria-label', 'Remove this parameter');
      const next = (change: Partial<ParamTarget>) => targets.map((x, j) => (j === k ? { ...x, ...change } : x));
      param.addEventListener('change', () => commitTargets(edge, next({ param: param.value })));
      amount.addEventListener('input', () => { readout.textContent = `${amount.value}%`; preview(edge, next({ amount: Number(amount.value) / 100 })); });
      amount.addEventListener('change', () => commitTargets(edge, next({ amount: Number(amount.value) / 100 })));
      remove.addEventListener('click', () => commitTargets(edge, targets.filter((_, j) => j !== k)));
      row.append(param, amount, readout, remove);
      return row;
    }));
    const free = knobs.find((p) => !targets.some((t) => t.param === p.name));
    cablePanel.querySelector<HTMLButtonElement>('[data-patch-cable-add]')!.disabled = !free;
    cablePanel.hidden = false;
    icons();
  };
  cablePanel.querySelector('[data-patch-cable-add]')!.addEventListener('click', async () => {
    const edge = shownCable ? edgeOf(shownCable) : undefined;
    if (!edge) return;
    const targets = edge.data?.targets ?? [], free = (await knobsOf(edge.target.node)).find((p) => !targets.some((t) => t.param === p.name));
    if (free) commitTargets(edge, [...targets, { param: free.name, amount: 0.5 }]);
  });
  cablePanel.querySelector('[data-patch-cable-close]')!.addEventListener('click', () => { shownCable = null; cablePanel.hidden = true; });
  flow.addEventListener('workflow-select', (e) => void showCable((e as CustomEvent<{ edge: string | null }>).detail.edge));
  /** A new parameter cable moves the target's most audible knob by half its turn (a cutoff, a drive, the wet or the
   * mix, else the first knob: a reverb's first, its decay, barely changes under modulation), and shows its panel. A
   * value source's cable (an arp's) sets the target's note at amount 1, so it plays its notes, else the knob as above. */
  const target = async (edge: PatchEdge) => {
    const knobs = await knobsOf(edge.target.node), value = VALUE_SOURCES.has(nodeOf(edge.source.node)?.type ?? '');
    const first = (value ? PITCHES : AUDIBLE).map((name) => knobs.find((p) => p.name === name)).find(Boolean) ?? AUDIBLE.map((name) => knobs.find((p) => p.name === name)).find(Boolean) ?? knobs[0];
    if (!first || !edgeOf(edge.id) || edgeOf(edge.id)!.data?.targets) return;
    commitTargets(edge, [{ param: first.name, amount: value ? 1 : 0.5 }]);
    W.select(flow, [], edge.id);
  };

  // --- the canvas's gestures (requested 2026-12-09)
  const canvas = flow.parentElement!, page = root.ownerDocument;
  const world = (x: number, y: number): Point => {
    const r = flow.getBoundingClientRect(), cam = W.camera(flow);
    return { x: (x - r.left - cam.x) / cam.zoom, y: (y - r.top - cam.y) / cam.zoom };
  };
  /** The cable under a point of the page (a param cable's label counts), or undefined. */
  const cableAt = async (x: number, y: number, target: Element): Promise<string | undefined> => {
    const label = target.closest<HTMLElement>('.workflow-edge-label')?.dataset.edgeId;
    if (label) return label;
    const c = canvasOf(flow), hit = c?.renderer?.hit;
    if (!hit) return undefined;
    const cam = W.camera(flow);
    return (await hit.call(c.renderer, world(x, y), 8 / cam.zoom)) ?? undefined;
  };
  const disconnect = (id: string) => {
    const edge = edgeOf(id);
    if (!edge) return;
    W.commit(flow, 'Disconnect', [{ kind: 'edges', id }]);
    say(`Removed the cable from ${nodeOf(edge.source.node)?.title} to ${nodeOf(edge.target.node)?.title}.`);
  };
  // The input and the output stay: Delete removes the rest of the selection (and any other way to drop them is undone
  // by the check of each edit).
  canvas.addEventListener('keydown', (e) => {
    if ((e.key !== 'Delete' && e.key !== 'Backspace') || e.ctrlKey || e.metaKey || !flow.contains(e.target as Node) || (e.target as Element).closest('input, select, textarea, [contenteditable="true"]')) return;
    const ids = flow.dataset.selected?.split(' ').filter(Boolean) ?? [];
    if (!ids.some((id) => isIo(nodeOf(id)))) return;
    W.select(flow, ids.filter((id) => !isIo(nodeOf(id))));
    say('The input and the output stay in the patch; drag them anywhere.');
  }, true);
  // where the last press began, for the double click and the pulled cable (a captured pointer's events target the editor)
  let press: { x: number; y: number; target: Element } | null = null;
  canvas.addEventListener('pointerdown', (e) => { press = { x: e.clientX, y: e.clientY, target: e.target as Element }; }, true);
  // A double click on a cable removes it; elsewhere on the canvas it fits the view, as the workflow's own does.
  canvas.addEventListener('dblclick', (e) => {
    const from = press?.target ?? (e.target as Element);
    if (from.closest('[data-node-id], .workflow-controls, .workflow-minimap, .workflow-group, [data-patch-cable]')) return;
    e.stopPropagation();
    void cableAt(e.clientX, e.clientY, from).then((id) => (id && edgeOf(id) ? disconnect(id) : W.fit(flow)));
  }, true);
  // A cable pulled off its input and let go over no module is removed (over a module, the workflow cables it there).
  canvas.addEventListener('pointerup', (e) => {
    // a drag that began on the input: a pan while a clicked input waits for its other end leaves the cable alone
    const pulled = canvasOf(flow)?.connection?.replaceId, from = press;
    if (!pulled || !from?.target.closest('[data-port-id][data-direction="input"]') || Math.hypot(e.clientX - from.x, e.clientY - from.y) < 4) return;
    if (page.elementFromPoint(e.clientX, e.clientY)?.closest('[data-node-id]')) return;
    // after the workflow has ended its drag
    setTimeout(() => disconnect(pulled), 0);
  }, true);

  // The context menu (defuss-shadcn's, opened on the release of a right click): its items for what is under the pointer.
  const menu = root.querySelector<HTMLElement>('[data-patch-menu]');
  if (menu) {
    const items = menu.querySelector<HTMLElement>('[data-patch-menu-items]')!, adds = menu.querySelector<HTMLElement>('[data-workflow-outlet="palette"]')!;
    let at: Point = { x: 0, y: 0 }, asked = 0;
    const item = (text: string, icon: string, run: () => void, destructive = false) => {
      const b = el('button', { type: 'button', className: 'context-menu-item' }, destructive ? { variant: 'destructive' } : {});
      b.setAttribute('role', 'menuitem');
      b.append(iconEl(icon), text);
      b.addEventListener('click', run);
      return b;
    };
    const show = (list: HTMLElement[]) => { items.replaceChildren(...list); items.hidden = !list.length; adds.hidden = list.length > 0; icons(); };
    canvas.addEventListener('contextmenu', (e) => {
      const target = e.target as Element, ask = ++asked;
      // the browser's own menu on fields and panels
      if (target.closest('input, select, textarea, [data-patch-cable], .workflow-controls')) { e.stopPropagation(); return; }
      at = world(e.clientX, e.clientY);
      const n = nodeOf(target.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId ?? '');
      if (n && !isIo(n)) {
        W.select(flow, [n.id]);
        show([...(modules.has(n.type) ? [item('Details', 'sliders-horizontal', () => void details(n.id))] : []), item(`Delete ${n.title}`, 'trash-2', () => { W.select(flow, [n.id]); W.action(flow, 'delete'); }, true)]);
        return;
      }
      // the palette, unless a cable is under the pointer (the answer comes before the button is let go)
      show([]);
      if (n) return;
      void cableAt(e.clientX, e.clientY, target).then((id) => {
        if (ask !== asked || !id || !edgeOf(id)) return;
        W.select(flow, [], id);
        show([item('Delete cable', 'unplug', () => disconnect(id), true)]);
      });
    }, true);
    // the palette here adds where the menu was opened, not in the middle of the view
    menu.addEventListener('click', (e) => {
      const type = (e.target as Element).closest<HTMLElement>('[data-workflow-action="add"]')?.dataset.workflowType;
      if (!type) return;
      e.preventDefault();
      e.stopPropagation();
      menu.hidePopover();
      W.addNode(flow, type, at);
    }, true);
    menu.addEventListener('toggle', (e) => {
      if ((e as ToggleEvent).newState !== 'open' || adds.hidden) return;
      const search = adds.querySelector<HTMLInputElement>('[data-workflow-search]');
      if (search?.value) { search.value = ''; search.dispatchEvent(new Event('input', { bubbles: true })); }
      search?.focus({ preventScroll: true });
    });
  }

  // Full screen: the page goes full screen with the editor laid over it (data-fullscreen, the app's CSS), not the editor
  // alone: the module windows live on the app's desktop outside the editor, and only the full-screen element's subtree
  // shows. A page that may not go full screen (an iframe without the permission) still gets the editor over it.
  const full = root.querySelector<HTMLButtonElement>('[data-patch-fullscreen]');
  if (full) {
    const fit = () => requestAnimationFrame(() => W.fit(flow));
    const shown = (on: boolean) => {
      root.toggleAttribute('data-fullscreen', on);
      full.setAttribute('aria-pressed', String(on));
      full.title = on ? 'Leave full screen' : 'Full screen';
      full.setAttribute('aria-label', full.title);
      full.replaceChildren(iconEl(on ? 'minimize' : 'maximize'));
      icons();
      fit();
    };
    full.addEventListener('click', () => {
      if (!root.hasAttribute('data-fullscreen')) {
        shown(true);
        void page.documentElement.requestFullscreen?.().catch(() => undefined);
      } else {
        shown(false);
        if (page.fullscreenElement) void page.exitFullscreen().catch(() => undefined);
      }
    });
    // Escape leaves the browser's full screen: the editor follows
    page.addEventListener('fullscreenchange', () => { if (!page.fullscreenElement && root.hasAttribute('data-fullscreen')) shown(false); else fit(); });
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && root.hasAttribute('data-fullscreen') && !page.fullscreenElement && !(e.target as Element).closest('[popover]')) shown(false);
    });
  }

  // Each committed edit: refused if it breaks the patch, else applied.
  flow.addEventListener('workflow-change', () => {
    if (loading) return;
    const next = W.export(flow), problem = validate(next);
    if (problem) {
      say(`Not in this patch: ${problem}.`);
      queueMicrotask(() => W.undo(flow));
      return;
    }
    const ops = diff(doc, next), prev = doc;
    doc = next;
    if (ops.some((x) => x.op === 'add') && palette.matches(':popover-open')) palette.hidePopover();
    for (const x of ops) if (x.op === 'remove') void windows.closed(x.node.id);
    for (const n of next.nodes) if (prev.nodes.find((p) => p.id === n.id)?.title !== n.title) void windows.retitle(n);
    // the mixer's slots follow its cables
    for (const n of next.nodes) if (modules.get(n.type)?.kind === 'mix') void windows.set(n.id, mixSlots(next, n.id));
    for (const x of ops) if (x.op === 'connect' && isParamCable(next, x.edge) && !x.edge.data?.targets) void target(x.edge);
    if (shownCable) void showCable(shownCable);
    if (engine?.playing && ops.length) engine.apply(next, ops).catch((e: Error) => say(`The patch could not apply that: ${e.message}`));
  });

  // --- play and stop
  const label = play.querySelector('span')!;
  const showPlaying = (on: boolean) => {
    play.setAttribute('aria-pressed', String(on));
    label.textContent = on ? 'Stop' : 'Play';
    root.toggleAttribute('data-playing', on);
  };
  const refreshInputs = async () => { await Promise.all([...inputs].map((f) => f())); };
  const start = async () => {
    play.disabled = true;
    say('Starting…');
    try {
      engine = await o.play(doc, async (id) => windows.view(nodeOf(id)!));
      engine.onMidi = (id, data) => activity.get(id)?.(data);
      showPlaying(true);
      const source = String(doc.nodes.find((n) => n.type === INPUT)?.data.source ?? DEFAULT_INPUT);
      say(isDevice(source) ? 'Playing. Use headphones: a microphone into speakers feeds back.' : 'Playing.');
      // the browser names its devices once the page may use the microphone (R3)
      void refreshInputs();
    } catch (e) {
      engine = null;
      showPlaying(false);
      say(`The patch could not start: ${(e as Error).message}`);
    } finally {
      play.disabled = false;
    }
  };
  const stop = () => { const e = engine; engine = null; showPlaying(false); if (e) o.stop(e); };
  play.addEventListener('click', () => void (engine ? stop() : start()));

  // --- saved patches
  const snapshot = async (): Promise<PatchDoc> => {
    const now = W.export(flow);
    const nodes = await Promise.all(now.nodes.map(async (n) => {
      const s = modules.has(n.type) ? await windows.settings(n.id) : null;
      return s ? { ...n, data: { ...n.data, ...s } } : n;
    }));
    return { ...now, title, nodes };
  };
  const load = async (given: PatchDoc, name = given.title) => {
    const next = movable(given);
    // refused before the current patch is touched: a patch of another editor may use modules this one does not offer
    const problem = validate(next), missing = [...new Set(next.nodes.filter((n) => ![INPUT, OUTPUT, MIDI_INPUT, MIDI_OUTPUT].includes(n.type) && !modules.has(n.type)).map((n) => n.type))];
    if (problem) throw new Error(problem);
    if (missing.length) throw new Error(`this editor does not offer ${missing.join(', ')}`);
    const wasPlaying = !!engine;
    if (engine) stop();
    shownCable = null;
    cablePanel.hidden = true;
    await windows.clear();
    loading = true;
    try { W.load(flow, next); } finally { loading = false; }
    doc = W.export(flow);
    title = name;
    if (titleEl) titleEl.textContent = name;
    W.fit(flow);
    if (wasPlaying) await start();
  };
  const files = root.querySelector<HTMLElement>('[data-patch-files]');
  if (files) {
    let store: Promise<PatchStore> | null = null;
    const patches = () => (store ??= (o.store ?? opfsPatches)()).catch((e: Error) => { store = null; throw e; });
    const list = files.querySelector<HTMLElement>('[data-patch-list]')!, nameInput = files.querySelector<HTMLInputElement>('[data-patch-name]')!;
    const fail = (what: string) => (e: unknown) => say(`${what}: ${(e as Error).message}`);
    // The patch whose delete button asks "Delete?", kept here rather than on the button: opening the panel refreshes the
    // list, which replaces its buttons, and a refresh between the two clicks used to drop the question, so the second
    // click asked again instead of deleting (the docs e2e caught it once listing read each revision's head).
    let armed: { name: string } | null = null;
    const refresh = async () => {
      const saved = await (await patches()).list();
      list.replaceChildren(...(saved.length ? saved.map((p) => {
        const li = el('li', { className: 'dap-patch-item' }, { patchItem: p.name });
        const name = el('span', { className: 'dap-patch-item-name', textContent: p.name, title: `Saved ${p.saved.toLocaleString()}` });
        const open = button('Open', null, { patchOpen: '' });
        open.addEventListener('click', () => void patches().then((s) => s.open(p.name)).then(async (f) => { await load(f.doc, f.name); files.hidePopover(); say(`Opened “${f.name}”.`); }).catch(fail('Could not open it')));
        // deleting asks once more on the same button: a saved patch cannot be brought back
        const del = button('', 'trash-2', { patchDelete: '' }, 'ghost', `Delete “${p.name}”`);
        del.dataset.size = 'icon-sm';
        del.setAttribute('aria-label', `Delete “${p.name}”`);
        const ask = () => {
          del.dataset.confirm = '';
          del.replaceChildren('Delete?');
          del.dataset.size = 'sm';
        };
        if (armed?.name === p.name) ask();
        del.addEventListener('click', () => {
          if (armed?.name !== p.name) {
            const mine = (armed = { name: p.name });
            ask();
            setTimeout(() => { if (armed === mine) { armed = null; void refresh().catch(() => undefined); } }, 4000);
            return;
          }
          armed = null;
          void patches().then((s) => s.remove(p.name)).then(() => { say(`Deleted “${p.name}”.`); return refresh(); }).catch(fail('Could not delete it'));
        });
        li.append(name, open, del);
        return li;
      }) : [el('li', { className: 'dap-patch-empty', textContent: 'None yet.' })]));
      icons();
    };
    place(files, () => root.querySelector<HTMLElement>('[data-patch-files-open]') ?? play);
    files.addEventListener('beforetoggle', (e) => {
      if ((e as ToggleEvent).newState !== 'open') return;
      if (!nameInput.value) nameInput.value = title;
      void refresh().catch(fail('Saved patches are not available'));
    });
    files.querySelector<HTMLFormElement>('[data-patch-save]')!.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = nameInput.value;
      void (async () => {
        const saved = await (await patches()).save(name, await snapshot());
        title = saved.name;
        if (titleEl) titleEl.textContent = saved.name;
        say(`Saved “${saved.name}” in this browser.`);
        await refresh();
      })().catch(fail('Could not save it'));
    });
    const download = (text: string, extension: string) => {
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const a = el('a', { href: url, download: `${title.trim().replace(/[^\p{L}\p{N}._-]+/gu, '-') || 'patch'}${extension}` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    files.querySelector('[data-patch-export]')!.addEventListener('click', () => void snapshot().then((d) => {
      download(writePatch(title, d), PATCH_EXTENSION);
      say(`Exported “${title}”.`);
    }).catch(fail('Could not export it')));
    // the patch as a rack file (.drack, plan 01 A3): its modules' processors from their view files, then patchToRack,
    // which refuses with the reason what a rack cannot play yet (a recorder, a MIDI cable)
    files.querySelector('[data-patch-export-rack]')!.addEventListener('click', () => void snapshot().then(async (d) => {
      const processors: Record<string, { readonly spec: ProcessorSpec }> = {};
      for (const n of d.nodes) {
        const m = modules.get(n.type);
        if (!m || processors[n.type] || ['mix', 'meter', 'analyzer', 'recorder', 'midi-recorder'].includes(m.kind)) continue;
        const p = (await viewFile(n.type)).processor;
        if (p) processors[n.type] = p;
      }
      download(await writeRackFile(title, patchToRack(d, modules, processors).doc), RACK_EXTENSION);
      say(`Exported “${title}” as a rack.`);
    }).catch(fail('Could not export it as a rack')));
    const importer = files.querySelector<HTMLInputElement>('[data-patch-import]')!;
    importer.addEventListener('change', () => {
      const file = importer.files?.[0];
      importer.value = '';
      if (!file) return;
      void file.text().then((text) => readPatch(text)).then(async (f) => { await load(f.doc, f.name); files.hidePopover(); say(`Imported “${f.name}”.`); }).catch(fail(`Could not import ${file.name}`));
    });
  }

  return {
    element: flow, snapshot, load, details, refreshInputs, say,
    ended: () => { engine = null; showPlaying(false); },
    get engine() { return engine; },
  };
}
