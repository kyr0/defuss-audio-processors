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

const globals = getBrowserGlobals(), host = globals.document.createElement('div');
renderSync(ModuleView({ spec: formantFilter.spec, id: 'formant', power: true, match: true, pair: true, extras: Figures() }), host, { browserGlobals: globals });
const html = [...host.childNodes].map((n) => renderToString(n)).join('');
const shown = formantFilter.spec.params.filter((p) => !HIDDEN[formantFilter.spec.name]?.includes(p.name)).map((p) => p.name);
const params = [...html.matchAll(/data-param="([^"]+)"/g)].map((m) => m[1]);
console.log(JSON.stringify({
  tiedToItsModule: processor === formantFilter,
  everyShownParam: shown.every((n) => params.includes(n)) && params.length === shown.length,
  xyPad: /data-xy/.test(html) && /aria-label="Vowel position"/.test(html),
  routing: /data-power/.test(html) && /data-match/.test(html),
  screens: (html.match(/class="dap-screen"/g) ?? []).length,
  inputPicker: /data-card-input/.test(html),
  // every module's and tool's view file loads from the installed package and names its module or tool
  views: Object.keys(VIEWS).length,
  unnamed: (await Promise.all(Object.entries(VIEWS).map(async ([path, load]) => { const v = await load(); return v.processor || v.tool ? null : path; }))).filter(Boolean),
}));
