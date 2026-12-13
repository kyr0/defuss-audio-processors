// Builds the docs site into docs/ (GitHub Pages serves docs/index.html): the package's own build (dist/ and wasm/)
// copied to docs/lib/ and resolved by an import map, the page's script bundled from site/, the defuss-shadcn files it
// uses, self-hosted fonts and the three input recordings. Everything the page loads comes from docs/, so it works on
// any static host and sends no request to a third party.
//
//     bun scripts/build-docs.ts [outDir]     (default docs; runs `bun run build` first unless --no-package)
//
// VERIFIED: two builds on one machine write identical bytes; make e2e rebuilds into tmp/ and fails when docs/ differs.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { PatchEditorView } from '../src/ui/patch/patch.tsx';
import { catalog, GROUPS, renderBrowser, rigModules } from '../site/catalog.ts';
import { html as ssr } from '../site/ssr.ts';
import { icon, MODULE_ICONS, SECTION_ICONS } from '../site/icons.ts';
import { searchDocuments } from '../site/search-docs.ts';
import { highlighter } from '../site/highlight.ts';
import { recordings, wav16 } from './docs-audio.ts';

const root = resolve(import.meta.dir, '..');
const args = process.argv.slice(2);
const out = resolve(root, args.find((a) => !a.startsWith('--')) ?? 'docs');
const log = (msg: string, kv: Record<string, unknown> = {}) =>
  console.log(`${new Date().toISOString()} INFO ${msg}`, ...Object.entries(kv).map(([k, v]) => `${k}=${v}`));

/** The defuss-shadcn parts the page uses: core, then components (CSS) and their scripts, in load order. */
const SHADCN_CSS = ['core', 'card', 'button', 'badge', 'label', 'input', 'select', 'switch', 'swap', 'navigation-menu', 'site-header', 'toggle-group', 'text-rotate', 'knob', 'number-input', 'envelope', 'tacho', 'shaders', 'search-box', 'kbd', 'command', 'progress', 'workflow', 'window', 'context-menu'];
const SHADCN_JS = ['core', 'toggle-group', 'number-input', 'knob', 'envelope', 'tacho', 'shaders', 'command', 'workflow', 'window', 'context-menu'];
const FONTS = ['bricolage-grotesque', 'instrument-sans', 'jetbrains-mono'];
/** The search worker's packages (site/search-worker.ts), whose licenses ship with the page. */
const SEARCH_PACKAGES = ['defuss-search', 'defuss-lexicalsearch', 'defuss-vectorsearch', 'defuss-brotli', 'onnxruntime-web', '@huggingface/tokenizers'];

function run(cmd: string[]): void {
  const p = Bun.spawnSync(cmd, { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(' ')} failed (${p.exitCode}):\n${p.stdout}\n${p.stderr}`);
}

/** Copies the files under `from` whose names pass `keep`, preserving the tree. */
function copyTree(from: string, to: string, keep: (name: string) => boolean): number {
  let n = 0;
  for (const name of readdirSync(from).sort()) {
    const src = join(from, name);
    // the views (dist/ui) are bundled into app.js from source, so the page needs no copy of them
    if (statSync(src).isDirectory()) { if (src !== join(root, 'dist/ui')) n += copyTree(src, join(to, name), keep); }
    else if (keep(name)) {
      mkdirSync(to, { recursive: true });
      cpSync(src, join(to, name));
      n++;
    }
  }
  return n;
}

if (!args.includes('--no-package')) run(['bun', 'run', 'build']);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// The package as a user installs it: dist/ (scripts only, as lib/js/: a folder named dist is gitignored) and the Wasm
// modules beside it, so dist's relative URLs (../../wasm/<group>/<name>.wasm, ./worklet.js) resolve unchanged.
const libFiles = copyTree(join(root, 'dist'), join(out, 'lib/js'), (n) => n.endsWith('.js')) + copyTree(join(root, 'wasm'), join(out, 'lib/wasm'), (n) => n.endsWith('.wasm'));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { exports: Record<string, { import: string }>; version: string; dependencies?: Record<string, string> };
// the views are bundled into app.js (uiSource), so the import map holds the modules only
const imports = Object.fromEntries(Object.entries(pkg.exports).filter(([key]) => !key.startsWith('./ui/')).map(([key, e]) => [`defuss-audio-processors${key.slice(1)}`, `./lib/js/${e.import.slice('./dist/'.length)}`]));
// defuss-dson by its bare name for the package's rack files (src/rack-file.ts imports it when one is read or written,
// the patch editor's Export rack): its ESM build, which imports nothing. Without it the import fails in the page.
mkdirSync(join(out, 'vendor'), { recursive: true });
cpSync(join(root, 'node_modules/defuss-dson/dist/index.mjs'), join(out, 'vendor/defuss-dson.js'));
imports['defuss-dson'] = './vendor/defuss-dson.js'; // .js: static servers send .mjs as octet-stream

// The packages modules come from (defuss-reverb, a dependency: defuss_reverb's parameters, Wasm, MIDI map and figures;
// defuss-drum-machine, an optional peer: the drum machines' Wasm, MIDI maps and faces), as installed: each entry this
// package's sources import and every file it reaches by a relative import or URL (its Wasm, workers, worklets), in the
// package's own layout under lib/<package>/, so those relative URLs resolve unchanged; and the notices of its bundled
// code (dist/licenses). The import map holds the entries and the page's bundle leaves them to it, so a module and its
// view share one copy; the page links the packages' styles.
// Why the reached files rather than the package's dist/: the drum machine's other entries reach 7.8 MB of engines the
// page never loads.
const DEPENDENCIES = [...Object.keys(pkg.dependencies ?? {}), 'defuss-drum-machine', 'defuss-music-workstation', 'defuss-va-synth'];
const sourceText = (dir: string): string => readdirSync(dir).map((n) => join(dir, n))
  .map((f) => (statSync(f).isDirectory() ? sourceText(f) : /\.tsx?$/.test(f) ? readFileSync(f, 'utf8') : '')).join('\n');
const ownSources = sourceText(join(root, 'src'));
let dependencyCss = '';
for (const dep of DEPENDENCIES) {
  const base = join(root, 'node_modules', dep), own = JSON.parse(readFileSync(join(base, 'package.json'), 'utf8')) as { exports: Record<string, string | { import?: string }> };
  const copied = new Set<string>();
  const reach = (file: string) => {
    if (copied.has(file)) return;
    copied.add(file);
    mkdirSync(dirname(join(out, 'lib', dep, file)), { recursive: true });
    cpSync(join(base, file), join(out, 'lib', dep, file));
    if (!file.endsWith('.js')) return;
    for (const [, ref] of readFileSync(join(base, file), 'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|new URL\(\s*)["'](\.\.?\/[^"']+)["']/g))
      reach(join(dirname(file), ref!));
  };
  const target = (key: string) => { const e = own.exports[key]; return typeof e === 'string' ? e : e?.import; };
  for (const name of new Set([...ownSources.matchAll(new RegExp(`['"](${dep}(?:/[^'"]+)?)['"]`, 'g'))].map((m) => m[1]!))) {
    const file = target(`.${name.slice(dep.length)}`);
    if (!file) throw new Error(`${name}: not an export of ${dep}`);
    reach(file.slice(2));
    imports[name] = `./lib/${dep}/${file.slice(2)}`;
  }
  for (const [key, e] of Object.entries(own.exports)) if (typeof e === 'string' && e.endsWith('.css') && !key.includes('*')) {
    reach(e.slice(2));
    dependencyCss += `<link rel="stylesheet" href="./lib/${dep}/${e.slice(2)}" />\n`;
  }
  if (existsSync(join(base, 'dist/licenses'))) copyTree(join(base, 'dist/licenses'), join(out, 'lib', dep, 'dist/licenses'), () => true);
}
// defuss-va-synth's firmware host names its worker, worklet and engines by computed paths (new URL(`${name}_engine.wasm`,
// assets)), which the scan above cannot follow, so the page serves its whole dist/ (1.8 MB), and the page of the free
// JL8000 image it boots (firmware/README.md: its license)
const vaSynth = join(root, 'node_modules/defuss-va-synth');
copyTree(join(vaSynth, 'dist'), join(out, 'lib/defuss-va-synth/dist'), (n) => /\.(m?js|wasm)$/.test(n));
mkdirSync(join(out, 'vendor/licenses'), { recursive: true });
cpSync(join(vaSynth, 'firmware/README.md'), join(out, 'vendor/licenses/defuss-va-synth-firmware.md'));
// defuss-reverb's dist/rings.js imports ringbuf.js by name (this package bundles it into its own dist instead): the
// page maps the name to ringbuf.js's ES build, which imports nothing; 0.4.0's exports name a dist/index.mjs it does not
// ship, so the build file is named here
cpSync(join(root, 'node_modules/ringbuf.js/dist/index.es.js'), join(out, 'vendor/ringbuf.js'));
imports['ringbuf.js'] = './vendor/ringbuf.js';

// defuss-shadcn: the minified core and components, unchanged.
const shadcn = join(root, 'node_modules/defuss-shadcn/dist/components');
const shadcnVersion = (JSON.parse(readFileSync(join(root, 'node_modules/defuss-shadcn/package.json'), 'utf8')) as { version: string }).version;
const file = (name: string, ext: string) => (['core', 'shaders'].includes(name) ? `${name}.min.${ext}` : `${name}/${name}.min.${ext}`);
for (const name of new Set([...SHADCN_CSS.map((n) => file(n, 'css')), ...SHADCN_JS.map((n) => file(n, 'js'))])) {
  mkdirSync(dirname(join(out, 'vendor/shadcn', name)), { recursive: true });
  cpSync(join(shadcn, name), join(out, 'vendor/shadcn', name));
}
cpSync(join(shadcn, 'NOTICE.txt'), join(out, 'vendor/shadcn/NOTICE.txt'));
// The licenses of what the page ships: shadcn (with its NOTICE above), the router, defuss-dson and lucide in app.js (and
// defuss-dson in vendor/), the fonts, and
// the search worker's packages (search-worker.js; ONNX Runtime Web's WASM it loads from jsDelivr; defuss-brotli also
// decodes the LM-1's collection).
for (const name of ['defuss-shadcn', 'defuss-dom-router', 'defuss-dson', 'lucide', ...FONTS.map((f) => `@fontsource-variable/${f}`), ...SEARCH_PACKAGES, ...DEPENDENCIES, 'ringbuf.js']) {
  mkdirSync(join(out, 'vendor/licenses'), { recursive: true });
  // onnxruntime-web's package carries no license file: site/licenses/ holds its MIT text from microsoft/onnxruntime
  const own = join(root, 'site/licenses', `${name.replace('/', '-')}.txt`), text = statSync(own, { throwIfNoEntry: false }) ? own : join(root, 'node_modules', name, 'LICENSE');
  cpSync(text, join(out, 'vendor/licenses', `${name.replace('@fontsource-variable/', 'font-').replace('/', '-')}.txt`));
}
// the module packages' notices for the code they carry (the drum machine's Lemus circuits and MAME CPU core, the synths'
// Gearmulator emulators)
for (const dep of DEPENDENCIES) for (const n of ['NOTICE.md', 'THIRD_PARTY.md', 'THIRD_PARTY.txt']) {
  if (existsSync(join(root, 'node_modules', dep, n))) cpSync(join(root, 'node_modules', dep, n), join(out, 'vendor/licenses', `${dep}-${n}`));
}
// and defuss-brotli's, for the Rust crates in its decoder's Wasm
cpSync(join(root, 'node_modules/defuss-brotli/THIRD_PARTY_NOTICES.txt'), join(out, 'vendor/licenses/defuss-brotli-THIRD_PARTY_NOTICES.txt'));
cpSync(join(root, 'THIRD_PARTY.txt'), join(out, 'THIRD_PARTY.txt'));
cpSync(join(root, 'LICENSE'), join(out, 'LICENSE.txt'));

// Fonts: each package's CSS with its url()s pointing at the copied files.
let fontsCss = '';
for (const font of FONTS) {
  const dir = join(root, 'node_modules/@fontsource-variable', font), css = readFileSync(join(dir, 'index.css'), 'utf8');
  for (const [, ref] of css.matchAll(/url\(\.\/files\/([^)]+)\)/g)) {
    mkdirSync(join(out, 'vendor/fonts'), { recursive: true });
    cpSync(join(dir, 'files', ref!), join(out, 'vendor/fonts', ref!));
  }
  fontsCss += `/* @fontsource-variable/${font} (OFL-1.1) */\n${css.replaceAll('url(./files/', 'url(./fonts/')}\n`;
}
writeFileSync(join(out, 'vendor/fonts.css'), fontsCss);

// The page's script: site/app.ts with the package left to the import map.
/** The bundler resolves the package's own name through package.json, not tsconfig's paths, so the views are pointed at
 * their sources here. */
const uiSource: import('bun').BunPlugin = {
  name: 'ui-source',
  setup(build) {
    // a view's import of its module (../../filters/formant_filter.ts) is the published module, not a second copy; an
    // import of the core (../../live.ts, the patch engine's) is the package's root, which exports it
    build.onResolve({ filter: /^\.\.?\// }, ({ path, importer }) => {
      const ui = join(root, 'src/ui'), target = join(importer, '..', path);
      if (!importer.startsWith(ui) || target.startsWith(ui) || !target.startsWith(join(root, 'src'))) return undefined;
      const sub = target.slice(join(root, 'src').length + 1).replace(/\.ts$/, '');
      return { path: GROUP_DIRS.includes(sub.split('/')[0]!) ? `defuss-audio-processors/${sub}` : 'defuss-audio-processors', external: true };
    });
    build.onResolve({ filter: /^defuss-audio-processors\/ui\// }, ({ path }) => {
      const base = join(root, 'src', path.slice('defuss-audio-processors/'.length));
      return { path: existsSync(`${base}.tsx`) ? `${base}.tsx` : `${base}.ts` };
    });
  },
};
/** The package's module folders; src/ui is not one of them. */
const GROUP_DIRS = ['effects', 'filters', 'modulators', 'producers', 'utilities', 'analysis'];
// Split: each module's view (src/ui/views.ts loads them on demand) and the module it imports come in a chunk of their
// own when a card or a rig node needs them; unsplit, the bundle would import all 74 modules with the page.
const bundle = await Bun.build({
  entrypoints: [join(root, 'site/app.ts')], target: 'browser', format: 'esm', minify: true, sourcemap: 'none', splitting: true,
  naming: { entry: '[name].[ext]', chunk: 'chunks/[name]-[hash].[ext]' },
  // the page loads the package's modules as published (docs/lib, the import map); its views (src/ui) are bundled
  external: ['defuss-audio-processors', 'defuss-audio-processors/worklet', ...GROUP_DIRS.map((g) => `defuss-audio-processors/${g}/*`), ...DEPENDENCIES.flatMap((d) => [d, `${d}/*`])],
  plugins: [uiSource],
});
if (!bundle.success) throw new AggregateError(bundle.logs, 'site bundle failed');
for (const o of bundle.outputs) {
  mkdirSync(dirname(join(out, o.path)), { recursive: true });
  writeFileSync(join(out, o.path), await o.text());
}

// The search worker (site/search-worker.ts): ONNX Runtime Web without its WASM inside (the export condition), which
// the worker loads from jsDelivr at the installed version; the Brotli decoder's WASM beside the page.
const ortVersion = JSON.parse(readFileSync(join(root, 'node_modules/onnxruntime-web/package.json'), 'utf8')).version as string;
const searchBundle = await Bun.build({
  entrypoints: [join(root, 'site/search-worker.ts')], target: 'browser', format: 'esm', minify: true, sourcemap: 'none',
  conditions: ['onnxruntime-web-use-extern-wasm'], define: { ORT_VERSION: JSON.stringify(ortVersion) },
});
if (!searchBundle.success) throw new AggregateError(searchBundle.logs, 'search worker bundle failed');
writeFileSync(join(out, 'search-worker.js'), await searchBundle.outputs[0]!.text());
mkdirSync(join(out, 'vendor/brotli'), { recursive: true });
cpSync(join(root, 'node_modules/defuss-brotli/dist/decompressor.wasm'), join(out, 'vendor/brotli/decompressor.wasm'));

// The cards, rendered from the package's own specs and doc comments.
const cards = await catalog(root, (path) => import(join(root, 'src', `${path}.ts`)));
const { browser, index } = renderBrowser(cards);
// The search corpus: every card and section (site/search-docs.ts).
writeFileSync(join(out, 'search.json'), JSON.stringify(searchDocuments(cards, GROUPS, {
  module: (path) => icon(MODULE_ICONS[path] ?? '', 'dap-search-icon'), section: (id) => icon(SECTION_ICONS[id] ?? '', 'dap-search-icon'),
})));
// a recorder's card and the MIDI transformer's have a live demo and no offline one
const processors = cards.filter((c) => c.processor).length, liveOnly = cards.filter((c) => c.group === 'recorders' || c.kind === 'midi-transformer').length, tools = cards.length - processors - liveOnly;
const facts = `<li><b>${processors}</b> audio processors</li><li><b>${tools}</b> analysis processors</li><li><b>${(cards.length - liveOnly) * 2 + liveOnly}</b> live and offline demos</li><li><b>v${pkg.version}</b> GPL-3.0</li>`;
const css = SHADCN_CSS.map((n) => `<link rel="stylesheet" href="./vendor/shadcn/${file(n, 'css')}" />`).join('\n');
const js = SHADCN_JS.map((n) => `<script type="module" src="./vendor/shadcn/${file(n, 'js')}"></script>`).join('\n');
const html = readFileSync(join(root, 'site/index.html'), 'utf8')
  .replace('<!--SHADCN_CSS-->', css + '\n' + dependencyCss.trimEnd())
  .replace('<!--SHADCN_JS-->', js)
  .replace('IMPORT_MAP', JSON.stringify({ imports }, null, 1))
  .replace('<!--INDEX-->', index)
  .replace('<!--FACTS-->', facts)
  .replace('<!--INSTALL-->', (await highlighter())('bun add defuss-audio-processors', 'shellscript'))
  .replace('<!--SECTIONS-->', browser)
  // the hero rig (site/rig): the library's patch editor, and its palette as JSON in a script element, with < escaped so
  // no text in it can close the element
  .replace('<!--RIG-->', ssr(PatchEditorView({ id: 'dap-rig', title: 'Guitar rig', hint: 'Play runs the rig on your default input; pick a recording at the input to play without one. Double-click a module, or press Details, for its controls; drag from a port to cable, from an LFO\'s mod out to a module\'s params to modulate it; double-click a cable, or drag it off its input, to remove it; right-click for more.' })))
  .replace('<!--RIG_MODULES-->', JSON.stringify(rigModules(cards)).replaceAll('<', '\\u003c'));
writeFileSync(join(out, 'index.html'), html);
cpSync(join(root, 'site/site.css'), join(out, 'site.css'));
cpSync(join(root, 'site/coi.js'), join(out, 'coi.js'));
// GitHub Pages' custom domain (audio-processors.defuss.org): the build empties docs/, so the domain file comes from site/
cpSync(join(root, 'site/CNAME'), join(out, 'CNAME'));
// GitHub Pages runs Jekyll unless told not to; the site needs none of it.
writeFileSync(join(out, '.nojekyll'), '');

// The input recordings.
mkdirSync(join(out, 'audio'), { recursive: true });
for (const [name, channels] of Object.entries(await recordings())) writeFileSync(join(out, 'audio', `${name}.wav`), wav16(channels, name.length));
// The LM-1's collections as the installed defuss-music-workstation publishes them for the web: its list
// (dist/collections.json: each pack's label, Brotli-packed size, and its unpacked size and SHA-256, which site/audio.ts
// checks) and each listed file (Libre Studio's dist/libre.dmw.br), copied to audio/lm1/ with the URL pointing beside it.
// Why the published file rather than assets/libre.dmw: it holds the same 235 multisounds in 18.7 MB where the unpacked
// pack takes 40 MB of the repository's docs/.
const published = join(root, 'node_modules/defuss-music-workstation/dist');
mkdirSync(join(out, 'audio/lm1'), { recursive: true });
const collections = (JSON.parse(readFileSync(join(published, 'collections.json'), 'utf8')) as { url: string; compressed: number }[]).map((c) => {
  const file = basename(c.url);
  if (statSync(join(published, file)).size !== c.compressed) throw new Error(`defuss-music-workstation dist/${file}: not the ${c.compressed} bytes its list gives`);
  cpSync(join(published, file), join(out, 'audio/lm1', file));
  return { ...c, url: file };
});
writeFileSync(join(out, 'audio/lm1/collections.json'), `${JSON.stringify(collections, null, 2)}\n`);

log('docs built', { out: relative(root, out) || '.', cards: cards.length, lib: libFiles, shadcn: shadcnVersion });
