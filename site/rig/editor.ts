/** The hero's rig (plans/2026-12-08_21-49_hero-rig-workflow.md, plans/2026-12-09_02-10_patch-components-param-cables.md):
 * the library's patch editor (defuss-audio-processors/ui/patch) on the default guitar rig, played as the page's
 * session (site/audio.ts, so Panic, the master meter and PEAK SHARE follow it), with the site's recordings as inputs
 * besides the devices, and the input choice remembered across visits.
 * VERIFIED: e2e/docs.ts loads the default rig, plays it, mutes it, opens windows, edits the rig and cables an LFO
 * while it plays, and saves, opens, exports and imports patches. */
import { rememberInput, isDevice, openInput } from 'defuss-audio-processors/ui/patch/devices';
import { DEMO_SOURCES, demoMidi, isDemoMidi } from './midi-demo.ts';
import { mountPatch } from 'defuss-audio-processors/ui/patch/editor';
import { PatchEngine } from 'defuss-audio-processors/ui/patch/engine';
import type { PatchModule } from 'defuss-audio-processors/ui/patch/model';
import { viewFile } from 'defuss-audio-processors/ui/patch/windows';
import { active, begin, end, graph, meter, onSession, playing, recording, RATE, sampleFor, type RecordingName, type Session } from '../audio.ts';
import { defaultRig } from './default.ts';

const RECORDINGS = [['keys', 'Keys'], ['groove', 'Groove'], ['voice', 'Voice'], ['plucks', 'Plucks'], ['song', 'Song']] as const;

/** The rig in `root` (the hero's PatchEditorView); its windows go to `desktop`. `icons` fills in lucide icons. */
export function mountRig(root: HTMLElement, desktop: HTMLElement, icons: () => void): void {
  const modules = JSON.parse(document.getElementById('dap-rig-modules')!.textContent!) as PatchModule[];
  const remembered = rememberInput(), midiIn = rememberInput('defuss-audio-processors:midi-in'), midiOut = rememberInput('defuss-audio-processors:midi-out');
  let session: Session | null = null;
  const editor = mountPatch({
    root, desktop, modules, icons, remembered,
    doc: defaultRig(remembered.get() ?? 'default', midiIn.get() ?? 'none', midiOut.get() ?? 'none'),
    sources: RECORDINGS.map(([id, name]) => ({ value: `rec:${id}`, label: `Recording: ${name}` })),
    midiSources: [...DEMO_SOURCES],
    rememberedMidi: { input: midiIn, output: midiOut },
    async play(doc, view) {
      const g = await graph();
      let engine: PatchEngine | null = null;
      const s: Session = {
        card: 'rig', mode: 'live', graph: g,
        tick: () => engine?.tick(),
        delay: () => engine?.delay() ?? null,
        stop: () => engine?.stop(),
      };
      begin(s);
      session = s;
      try {
        engine = await PatchEngine.start({
          context: g.context, destination: g.master, view,
          processor: async (path) => (await viewFile(path)).processor!,
          source: async (value) => (isDevice(value) ? openInput(g.context, value) : playing(g, (await recording(value.slice(4) as RecordingName)).channels, true, RATE, false)),
          started: (live) => meter(g, live),
          midiSource: (value, listener) => (isDemoMidi(value) ? Promise.resolve(demoMidi(listener, value)) : null),
          // a sample source node plays the keys, a melodic recording its MIDI notes transpose; the LM-1 its collection
          sample: (module) => sampleFor(module, 'keys'),
        }, doc);
      } catch (e) {
        end(s);
        throw e;
      }
      return engine;
    },
    stop() { if (session && active() === session) end(session); session = null; },
  });
  onSession((s) => { if (s?.card !== 'rig') editor.ended(); });
  // what the page's e2e reads: the editor, the document and the playing engine's per-node delays
  (globalThis as { __rig?: unknown }).__rig = {
    element: editor.element, details: editor.details, editor,
    doc: () => (globalThis as unknown as { df$: { shadcn: { workflow: { export(el: HTMLElement): unknown } } } }).df$.shadcn.workflow.export(editor.element),
    delays: () => editor.engine?.delays() ?? null,
  };
}
