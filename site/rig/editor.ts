/** The hero's rig editor (plans/2026-12-08_21-49_hero-rig-workflow.md P2, requested 2026-12-08): defuss-shadcn's
 * workflow editor with the rig's node types, the Play button, and the wiring between the editor, the module windows
 * (views.tsx) and the audio (engine.ts). Every committed edit is checked (model.validate: one locked input and output)
 * and turned into operations (model.diff), which the windows and, while the rig plays, the engine apply.
 * Why the workflow's own palette, history and connection checks rather than a rig editor of our own: the component
 * already refuses cycles and type mismatches, undoes, and adds from a searchable palette; the rig only adds audio.
 * VERIFIED: e2e/docs.ts loads the default rig, plays it, mutes it, opens a window and edits the rig while it plays. */
import { createElement, Mic, SlidersHorizontal, Volume2, VolumeX, type IconNode } from 'lucide';
import { active, end, onSession } from '../audio.ts';
import { RigEngine } from './engine.ts';
import { defaultRig, diff, heightFor, INPUT, INPUT_PORTS, mixSlots, modulePorts, OUTPUT, OUTPUT_PORTS, validate, type RigDoc, type RigModule, type RigNode, type RigPort } from './model.ts';
import { RigViews } from './views.tsx';

interface NodeContext { updateData(data: Record<string, unknown>): void }
interface NodeType {
  type: string; label: string; category?: string; color?: string; ports: RigPort[]; width?: number; height?: number;
  mount(host: HTMLElement, node: RigNode, context: NodeContext): { update(node: RigNode): void; destroy(): void };
}
interface Workflow {
  register(target: HTMLElement, type: NodeType): void;
  load(target: HTMLElement, doc: RigDoc): void;
  export(target: HTMLElement): RigDoc;
  undo(target: HTMLElement): void;
}
const workflow = () => (globalThis as unknown as { df$: { shadcn: { workflow: Workflow } } }).df$.shadcn.workflow;

const svg = (node: IconNode, cls = 'dap-rig-glyph') => { const el = createElement(node); el.setAttribute('class', cls); el.setAttribute('aria-hidden', 'true'); return el; };
const RECORDINGS = [['keys', 'Keys'], ['groove', 'Groove'], ['voice', 'Voice'], ['plucks', 'Plucks'], ['song', 'Song']] as const;

/** The input choices: the default device first (R2), the other devices, then the site's recordings. Device names show
 * once the page may use the microphone; before that a browser lists devices without them. */
async function sources(): Promise<[string, string][]> {
  const devices = (await navigator.mediaDevices?.enumerateDevices?.().catch(() => []) ?? []).filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default');
  return [['default', 'Default input'], ...devices.map((d, k): [string, string] => [`device:${d.deviceId}`, d.label || `Input ${k + 1}`]), ...RECORDINGS.map(([id, name]): [string, string] => [`rec:${id}`, `Recording: ${name}`])];
}

/** The rig in `root` (the hero's .dap-rig): the editor, its node types and the Play button. */
export function mountRig(root: HTMLElement, desktop: HTMLElement): void {
  const el = root.querySelector<HTMLElement>('.workflow')!, play = root.querySelector<HTMLButtonElement>('[data-rig-play]')!;
  const status = root.querySelector<HTMLElement>('[data-rig-status]')!;
  const modules = new Map((JSON.parse(document.getElementById('dap-rig-modules')!.textContent!) as RigModule[]).map((m) => [m.path, m]));
  const W = workflow();
  let doc: RigDoc = defaultRig(), engine: RigEngine | null = null;
  const say = (text: string) => { status.textContent = text; };

  const views = new RigViews(desktop, modules, (id) => (name, value) => engine?.set(id, name, value), (id) => (modules.get(doc.nodes.find((n) => n.id === id)?.type ?? '')?.kind === 'mix' ? mixSlots(doc, id) : {}));
  const nodeOf = (id: string) => doc.nodes.find((n) => n.id === id);
  const details = async (id: string) => { const n = nodeOf(id); if (n && modules.has(n.type)) await views.open(n).catch((e) => say(`Could not open ${n.title}: ${(e as Error).message}`)); };

  // A module's card: its picture and Details; a double click on the card opens its window too.
  for (const m of modules.values()) {
    const ports = modulePorts(m.kind);
    W.register(el, {
      type: m.path, label: m.label, category: m.group, color: m.kind === 'mix' ? 'chart-3' : m.group === 'Filters' ? 'chart-2' : 'chart-1',
      ports, width: 190, height: heightFor(ports),
      mount(host, node) {
        let id = node.id;
        host.classList.add('dap-rig-node');
        host.innerHTML = m.icon;
        const button = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', title: 'Open the module\'s controls (or double-click the card)' });
        button.dataset.variant = 'outline';
        button.dataset.size = 'sm';
        button.dataset.rigDetails = '';
        button.append(svg(SlidersHorizontal), ' Details');
        button.addEventListener('click', () => void details(id));
        host.append(button);
        return { update: (n) => { id = n.id; }, destroy: () => undefined };
      },
    });
  }
  // The input: a microphone with the input select. Its source is node data, so a change is an edit like any other.
  W.register(el, {
    type: INPUT, label: 'Input', ports: INPUT_PORTS, width: 190, height: heightFor(INPUT_PORTS) + 10,
    mount(host, node, context) {
      host.classList.add('dap-rig-node', 'dap-rig-io');
      const select = Object.assign(document.createElement('select'), { className: 'select' });
      select.dataset.size = 'sm';
      select.dataset.rigSource = '';
      select.setAttribute('aria-label', 'Rig input');
      const fill = async (value: string) => {
        const options = await sources();
        select.replaceChildren(...options.map(([v, label]) => Object.assign(document.createElement('option'), { value: v, textContent: label })));
        select.value = options.some(([v]) => v === value) ? value : 'default';
      };
      void fill(String(node.data.source ?? 'default'));
      select.addEventListener('change', () => context.updateData({ source: select.value }));
      // the names appear once the microphone is allowed
      const refresh = () => void fill(select.value);
      navigator.mediaDevices?.addEventListener?.('devicechange', refresh);
      host.append(svg(Mic, 'dap-rig-glyph dap-rig-io-glyph'), select);
      return {
        update: (n) => { const v = String(n.data.source ?? 'default'); if (select.value !== v) void fill(v); },
        destroy: () => navigator.mediaDevices?.removeEventListener?.('devicechange', refresh),
      };
    },
  });
  // The output: the speakers; a click mutes and unmutes.
  W.register(el, {
    type: OUTPUT, label: 'Output', ports: OUTPUT_PORTS, width: 190, height: heightFor(OUTPUT_PORTS) + 10,
    mount(host, node, context) {
      host.classList.add('dap-rig-node', 'dap-rig-io');
      const button = Object.assign(document.createElement('button'), { type: 'button', className: 'btn dap-rig-mute' });
      button.dataset.variant = 'outline';
      button.dataset.size = 'sm';
      button.dataset.rigMute = '';
      let muted = !!node.data.muted;
      const draw = () => {
        button.replaceChildren(svg(muted ? VolumeX : Volume2, 'dap-rig-glyph dap-rig-io-glyph'), muted ? ' Muted' : ' Speakers');
        button.setAttribute('aria-pressed', String(muted));
        button.title = muted ? 'Unmute the rig' : 'Mute the rig';
      };
      draw();
      button.addEventListener('click', () => { muted = !muted; draw(); context.updateData({ muted }); });
      host.append(button);
      return { update: (n) => { muted = !!n.data.muted; draw(); }, destroy: () => undefined };
    },
  });

  W.load(el, doc);
  // The palette (the workflow's outlet, a popover) opens under Add module and closes once it added one.
  const palette = root.querySelector<HTMLElement>('.dap-rig-palette')!, add = root.querySelector<HTMLElement>('[data-rig-add]')!;
  palette.addEventListener('beforetoggle', (e) => {
    if ((e as ToggleEvent).newState !== 'open') return;
    const r = add.getBoundingClientRect(), top = Math.min(r.bottom + 6, innerHeight - 220);
    palette.style.top = `${top}px`;
    palette.style.left = `${Math.max(8, Math.min(r.left, innerWidth - palette.getBoundingClientRect().width - 8))}px`;
    palette.style.maxHeight = `${Math.max(200, innerHeight - top - 12)}px`;
  });
  // A double click on a module's card opens its window. The editor's own handler only enters subworkflows (the rig has
  // none); a dblclick of a captured pointer targets the editor itself, and then the press has selected the node.
  el.addEventListener('dblclick', (e) => {
    const target = e.target as HTMLElement;
    if (target.closest('input, select, button, textarea')) return;
    const id = target.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId ?? (target === el ? el.dataset.selected?.split(' ')[0] : undefined);
    if (id) void details(id);
  });
  // Each committed edit: refused if it breaks the rig (an input or output duplicated or unlocked), else applied.
  el.addEventListener('workflow-change', () => {
    const next = W.export(el), problem = validate(next);
    if (problem) {
      say(`Not in this rig: ${problem}.`);
      queueMicrotask(() => W.undo(el));
      return;
    }
    const ops = diff(doc, next), prev = doc;
    doc = next;
    if (ops.some((o) => o.op === 'add') && palette.matches(':popover-open')) palette.hidePopover();
    for (const o of ops) if (o.op === 'remove') void views.closed(o.node.id);
    for (const n of next.nodes) if (prev.nodes.find((p) => p.id === n.id)?.title !== n.title) void views.retitle(n);
    // the mixer's slots follow its cables
    for (const n of next.nodes) if (modules.get(n.type)?.kind === 'mix') void views.set(n.id, mixSlots(next, n.id));
    if (engine?.playing && ops.length) engine.apply(next, ops).catch((e) => say(`The rig could not apply that: ${(e as Error).message}`));
  });

  const label = play.querySelector('span')!;
  const showPlaying = (on: boolean) => {
    play.setAttribute('aria-pressed', String(on));
    label.textContent = on ? 'Stop' : 'Play';
    root.toggleAttribute('data-playing', on);
  };
  play.addEventListener('click', async () => {
    if (engine?.playing) { engine = null; const s = active(); if (s?.card === 'rig') end(s); return; }
    play.disabled = true;
    say('Starting…');
    try {
      engine = await RigEngine.start(doc, async (id) => views.view(nodeOf(id)!));
      say(String(nodeOf('input')?.data.source ?? 'default').startsWith('rec:') ? 'Playing.' : 'Playing. Use headphones: a microphone into speakers feeds back.');
    } catch (e) {
      engine = null;
      say(`The rig could not start: ${(e as Error).message}`);
    } finally {
      play.disabled = false;
    }
  });
  onSession((s) => {
    showPlaying(s?.card === 'rig');
    if (s?.card !== 'rig') engine = null;
  });
  // what the page's e2e reads: the editor, the document and the playing engine's per-node delays
  (globalThis as { __rig?: unknown }).__rig = { element: el, details, doc: () => doc, delays: () => engine?.delays() ?? null };
}
