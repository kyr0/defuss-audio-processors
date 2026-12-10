// The package's views (./ui/*) as a consumer uses them: installed with their peer defuss, a module's view rendered on
// the server (defuss/server) from the processor it belongs to. Prints what run.ts checks: one control per shown
// parameter, the XY pad, the routing row and two screens, and no input picker (the host's, not the view's); and every
// view file of ./ui/views loads and names its module or tool.
// VERIFIED: make e2e (2026-12-08) printed tiedToItsModule, everyShownParam, xyPad and routing true, 2 screens, no picker.
import { getBrowserGlobals, renderSync, renderToString } from 'defuss/server';
import { formantFilter } from 'defuss-audio-processors/filters/formant_filter';
import { ModuleView } from 'defuss-audio-processors/ui/module-view';
import { Figures, processor } from 'defuss-audio-processors/ui/filters/formant_filter';
import { HIDDEN } from 'defuss-audio-processors/ui/config';
import { VIEWS } from 'defuss-audio-processors/ui/views';
import { CurveHistory, factoryShape, invertY, reverseX } from 'defuss-audio-processors/ui/curve-edit';
import { createMemoryStorage } from 'defuss-storage';
import { evaluateCurve, MidiStore, MidiTransformer, MidiVoice, PcmStore, readSmf, VOICES, writeSmf } from 'defuss-audio-processors';
import * as sampleRecorder from 'defuss-audio-processors/ui/recorders/sample_recorder';
import * as transformerView from 'defuss-audio-processors/ui/modulators/midi_transformer';

// every patch component, as an app such as a DAW imports it (plans/2026-12-09_02-10_patch-components-param-cables.md R4)
const patch = Object.fromEntries(await Promise.all(['model', 'route', 'engine', 'windows', 'editor', 'format', 'store', 'devices', 'midi', 'patch']
  .map(async (n) => [n, await import(`defuss-audio-processors/ui/patch/${n}`)])));
const { audioCable, INPUT, INPUT_PORTS, modulePorts, OUTPUT, OUTPUT_PORTS, paramCable, patchNode } = patch.model;
const doc = {
  schemaVersion: 1, id: 'p', title: 'Consumer', groups: [],
  nodes: [patchNode('input', INPUT, 'Input', 0, 0, INPUT_PORTS, {}, true), patchNode('fx', 'effects/chorus', 'Chorus', 200, 0, modulePorts('effect')), patchNode('lfo', 'modulators/synth_lfo', 'LFO', 0, 200, modulePorts('modulator')), patchNode('output', OUTPUT, 'Output', 400, 0, OUTPUT_PORTS, {}, true)],
  edges: [audioCable('a', 'input', 'fx'), audioCable('b', 'fx', 'output'), paramCable('c', 'lfo', 'fx', [{ param: 'mix', amount: 0.25 }])],
};

const globals = getBrowserGlobals(), host = globals.document.createElement('div'), editorHost = globals.document.createElement('div');
renderSync(ModuleView({ spec: formantFilter.spec, id: 'formant', power: true, match: true, pair: true, extras: Figures() }), host, { browserGlobals: globals });
const html = [...host.childNodes].map((n) => renderToString(n)).join('');
renderSync(patch.patch.PatchEditorView({ id: 'rig', title: 'Consumer rig' }), editorHost, { browserGlobals: globals });
const editorHtml = [...editorHost.childNodes].map((n) => renderToString(n)).join('');
// a recorder's view and its stores (plans/2026-12-09_17-05_recorders.md): the panel and its position knob on the
// server, a take overdubbed in a PcmStore, a MIDI take through a MIDI file and back
const recHost = globals.document.createElement('div');
renderSync(ModuleView({ spec: sampleRecorder.spec, id: 'rec', kind: 'recorder', extras: sampleRecorder.Figures(), screens: false }), recHost, { browserGlobals: globals });
const recHtml = [...recHost.childNodes].map((n) => renderToString(n)).join('');
const pcm = new PcmStore(2, 48000);
pcm.write(0, [Float32Array.of(0.25, 0.25)]);
pcm.write(1, [Float32Array.of(0.5, 0.5)]);
const midi = new MidiStore();
midi.add(0, Uint8Array.of(0x90, 60, 100));
midi.add(0.5, Uint8Array.of(0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7));
midi.add(1, Uint8Array.of(0x80, 60, 0));
const back = readSmf(writeSmf(midi.messages, 2));
// MIDI into a producer and the MIDI transformer (plans/2026-12-09_22-58_midi-producers-transformer.md): a note moved
// into D major and repeated, a saw's voice, and the transformer's view with one group per algorithm
const tf = new MidiTransformer(1), tfHost = globals.document.createElement('div');
const moved = tf.process(Uint8Array.of(0x90, 60, 100), 0, { algorithm: 0, key: 2, scale: 0 }).map((m) => m.data[1]);
const repeated = tf.process(Uint8Array.of(0x90, 64, 100), 0, { algorithm: 1, repeats: 2, delay: 100 }).map((m) => m.time);
const voice = new MidiVoice(VOICES.saw, { note: 69, level: -12 }).message(Uint8Array.of(0x90, 62, 127)).map((e) => `${e.param} ${e.value}`);
renderSync(ModuleView({ spec: transformerView.spec, id: 'tf', kind: 'midi-transformer', extras: transformerView.Figures(), screens: false }), tfHost, { browserGlobals: globals });
const tfHtml = [...tfHost.childNodes].map((n) => renderToString(n)).join('');
const store = patch.store.patchStore(createMemoryStorage());
await store.save('Consumer rig', doc);
const shown = formantFilter.spec.params.filter((p) => !HIDDEN[formantFilter.spec.name]?.includes(p.name)).map((p) => p.name);
const params = [...html.matchAll(/data-param="([^"]+)"/g)].map((m) => m[1]);
// The curve edits (plans/01 A2): a factory ramp reversed reads backwards, inverted upside down, and undo restores it.
const ramp = factoryShape('ramp'), reversed = reverseX(ramp), history = new CurveHistory(ramp);
history.commit(reversed);
const curveEdit = Math.abs(evaluateCurve(reversed, 0.25) - evaluateCurve(ramp, 0.75)) < 1e-12 && Math.abs(evaluateCurve(invertY(ramp), 0.25) - 0.25) < 1e-12 && history.undo() === ramp;
console.log(JSON.stringify({
  curveEdit,
  tiedToItsModule: processor === formantFilter,
  everyShownParam: shown.every((n) => params.includes(n)) && params.length === shown.length,
  xyPad: /data-xy/.test(html) && /aria-label="Vowel position"/.test(html),
  routing: /data-power/.test(html) && /data-match/.test(html),
  screens: (html.match(/class="dap-screen"/g) ?? []).length,
  inputPicker: /data-card-input/.test(html),
  // every module's and tool's view file loads from the installed package and names its module or tool
  views: Object.keys(VIEWS).length,
  unnamed: (await Promise.all(Object.entries(VIEWS).map(async ([path, load]) => { const v = await load(); return v.processor || v.tool || v.recorder || v.monitor ? null : path; }))).filter(Boolean),
  midi: {
    moved: moved.join() === '59',
    repeated: repeated.join() === '0,100,200',
    voice: voice.join() === 'note 62,level -12',
    view: /data-midi-roll/.test(tfHtml) && (tfHtml.match(/fieldset class="dap-group"/g) ?? []).length === 5 && /data-when="algorithm=2"/.test(tfHtml),
  },
  recorders: {
    panel: /data-rec-record/.test(recHtml) && /data-rec-file/.test(recHtml) && /data-rec-chart="store"/.test(recHtml) && /data-param="position"/.test(recHtml) && !/class="dap-screen"/.test(recHtml),
    // the second write adds from frame 1 and runs one frame past the end
    overdub: [...pcm.read(0, 3)[0]].join() === '0.25,0.75,0.5' && pcm.length === 3,
    midiFile: back.messages.map((m) => [...m.data].join(' ')).join('|') === '144 60 100|240 126 127 6 1 247|128 60 0' && back.duration === 2,
  },
  patch: {
    modules: Object.keys(patch).length,
    // the editor's markup: the workflow canvas, Play, the palette and the patches panel
    editor: /class="workflow"/.test(editorHtml) && /data-rig-play/.test(editorHtml) && /data-workflow-outlet="palette"/.test(editorHtml) && /data-patch-save/.test(editorHtml) && /data-context-menu="rig-menu"/.test(editorHtml) && /data-patch-menu/.test(editorHtml) && /data-patch-fullscreen/.test(editorHtml),
    roundTrip: JSON.stringify(patch.format.readPatch(patch.format.writePatch('x', doc)).doc) === JSON.stringify(doc),
    saved: (await store.list()).map((p) => p.name).join() === 'Consumer rig' && (await store.open('Consumer rig')).doc.edges[2].data.targets[0].amount === 0.25,
  },
}));
