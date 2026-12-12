// The docs site's contract with the package (requested 2026-12-05): every module can be tested live and offline, so
// every export gets one card with both buttons, and every parameter a card shows has a control bound to it.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalog, controls, renderBrowser, renderCard } from '../../site/catalog.ts';
import { MODULE_ICONS, SECTION_ICONS } from '../../site/icons.ts';
import { OSCILLATORS } from '../../site/pulse.ts';
import { FACED } from '../../src/ui/config.ts';
import { grouped } from '../../src/ui/layouts.ts';

const root = join(import.meta.dir, '../..');
const cards = await catalog(root, (path) => import(join(root, 'src', `${path}.ts`)));
const exports = Object.keys(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).exports).filter((k) => k !== '.' && k !== './worklet' && !k.startsWith('./ui/'));

describe('docs catalog', () => {
  test('the distortion card has a panel with its own knob for each of the six types', () => {
    const html = renderCard(cards.find((c) => c.path === 'effects/distortion')!);
    expect([...html.matchAll(/data-mode="(\d)"/g)].map((m) => m[1])).toEqual(['0', '1', '2', '3', '4', '5']);
  });

  test('one card per package export, each with Live and Render; a card per recorder, with Live and the recorder', () => {
    const modules = cards.filter((c) => c.processor || c.group === 'analysis' || c.path === 'utilities/resampler');
    expect(modules.map((c) => `./${c.path}`).sort()).toEqual(exports.sort());
    for (const card of modules) {
      const html = renderCard(card);
      expect(html).toContain('data-action="live"');
      expect(html).toContain('data-action="offline"');
    }
    // requested 2026-12-09 (plans/2026-12-09_17-05_recorders.md D4)
    const recorders = cards.filter((c) => c.group === 'recorders');
    expect(recorders.map((c) => c.path)).toEqual(['recorders/midi_recorder', 'recorders/sample_recorder']);
    for (const card of recorders) {
      const html = renderCard(card);
      expect(`${card.path} ${html.includes('data-action="live"')} ${html.includes('data-action="offline"')} ${html.includes('data-rec-record')} ${html.includes('data-param="position"')}`).toBe(`${card.path} true false true true`);
    }
  });

  // requested 2026-12-09 (plans/2026-12-09_22-58_midi-producers-transformer.md R1, R2, D4)
  test('the cards of the modules MIDI plays have a MIDI in; the transformer card plays live only, with MIDI in and out', () => {
    const midi = cards.filter((c) => renderCard(c).includes('data-card-midi-in') && c.processor).map((c) => c.path).sort();
    // and the reverb with a MIDI map of its own (requested 2026-12-12: defuss-reverb controlled via MIDI), and the drum
    // machines (requested 2026-12-12: the 808 and 909 as producers that receive MIDI)
    expect(midi).toEqual(['effects/defuss_reverb', 'modulators/envelope', 'modulators/trigger_random', 'producers/arp', 'producers/dm808', 'producers/dm909', 'producers/jl8000', 'producers/la303', 'producers/lm1', 'producers/ls101', 'producers/noise', 'producers/parameter_producer', 'producers/sample_source', 'producers/saw', 'producers/sine', 'producers/square', 'producers/triangle', 'producers/vaccine_b']);
    const card = cards.find((c) => c.path === 'modulators/midi_transformer')!, html = renderCard(card);
    expect([card.group, card.kind, html.includes('data-action="live"'), html.includes('data-action="offline"'), html.includes('data-card-midi-in'), html.includes('data-card-midi-out'), html.includes('data-midi-roll')])
      .toEqual(['modulators', 'midi-transformer', true, false, true, true, true]);
    expect(card.importHtml).toContain('MidiTransformer');
    // one group per algorithm, shown while it is chosen; the tuning knobs read C to B
    expect([...html.matchAll(/data-group="([^"]+)"(?: data-when="([^"]+)")?/g)].map((m) => `${m[1]}=${m[2] ?? ''}`)).toEqual(["Algorithm=", "Can't Go Wrong=algorithm=0", 'Note Repeater=algorithm=1', 'Microtuner=algorithm=2', 'Humanizer=algorithm=3']);
    for (const name of ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']) expect(html).toContain(`>${name}</label>`);
  });

  test('every shown parameter of a processor has a control or an event button', () => {
    for (const card of cards.filter((c) => c.processor)) {
      const { rack, events } = controls(card);
      // the drum machines' faces (their package's figures) carry all their controls
      const face = FACED.has(card.processor!.spec.name) ? renderCard(card) : '';
      const bound = new Set([...`${rack}${events}${face}`.matchAll(/data-(?:param|event)="([^"]+)"/g)].map((m) => m[1]));
      // set another way: synth_lfo's and volume_shaper's custom shapes are not drawn, distortion's drive comes from one knob per type
      // (tests/site/distortion-modes.test.ts), legato_filter's triggers from the melody its card plays, step_gate's
      // steps beyond its default 16 from stepPattern(), the interpolator's input source (the card feeds it none),
      // parameter_producer's points from its envelope editor's inputs (site/points.ts, tests/site/points.test.ts), the
      // mixer's slots 5 to 8, which its card leaves empty, defuss_reverb's bypass, which the card's on switch does, and the
      // LM-1's notes, which its MIDI map writes
      const hidden = { synth_lfo: /^custom/, volume_shaper: /^custom/, distortion: /^drive$/, legato_filter: /^trigger$/, step_gate: /^step(1[7-9]|2\d|3[0-2])$/, interpolator: /^source$/, parameter_producer: /^point(s|\d+(Time|Value|Curve))$/, mixer: /^in[5-8]$/, defuss_reverb: /^bypass$/, lm1: /^(key|noteOn|noteOff|allOff)$/ }[card.processor!.spec.name] ?? /^$/;
      for (const p of card.processor!.spec.params) if (!hidden.test(p.name)) expect(`${card.path}.${p.name}: ${bound.has(p.name)}`).toBe(`${card.path}.${p.name}: true`);
    }
  });

  test('a knob starts inside its parameter range', () => {
    for (const card of cards.filter((c) => c.processor)) {
      for (const [, name, min, max, value] of controls(card).rack.matchAll(/data-param="([^"]+)" min="([^"]+)" max="([^"]+)" step="[^"]+" value="([^"]+)"/g))
        expect(`${card.path}.${name} ${Number(value) >= Number(min) && Number(value) <= Number(max)}`).toBe(`${card.path}.${name} true`);
    }
  });

  // Requested 2026-12-06: the import lines are highlighted with Shiki, a colour per theme.
  test("every card's import line is highlighted for the light and the dark theme", () => {
    for (const card of cards) expect(`${card.path} ${/<code class="dap-import"><span style="--shiki-light:#[0-9A-F]{6};--shiki-dark:#[0-9A-F]{6}">import<\/span>/.test(renderCard(card))}`).toBe(`${card.path} true`);
  });

  // Requested 2026-12-05: an on/off switch on every module card, a loudness match on those with an input.
  test('cards that play a module have on/off; those with an input also match loudness', () => {
    const has = (path: string) => { const html = renderCard(cards.find((c) => c.path === path)!); return [html.includes('data-power'), html.includes('data-match')]; };
    for (const path of ['effects/reverb', 'filters/svf_filter', 'effects/distortion', 'filters/upsampler', 'filters/linkwitz_riley_filter', 'modulators/envelope',
      'effects/sidechain_compressor', 'effects/vocoder', 'modulators/envelope_follower', 'modulators/step_gate', 'effects/tape_stop', 'effects/pitch_shifter'])
      expect(`${path} ${has(path)}`).toBe(`${path} true,true`);
    for (const path of ['producers/noise', 'producers/sample_source', 'utilities/portamento_slope']) expect(`${path} ${has(path)}`).toBe(`${path} true,false`);
    // a before screen beside the after screen only where there is an input
    for (const [path, tags] of [['effects/reverb', 'before after'], ['producers/noise', ''], ['analysis/key_detect', '']] as const)
      expect(`${path} ${[...renderCard(cards.find((c) => c.path === path)!).matchAll(/class="dap-screen-tag">(\w+)</g)].map((m) => m[1]).join(' ')}`).toBe(`${path} ${tags}`);
    // Requested 2026-12-07: on/off and the gain compensation in a row over the screens, the input pickers in the in
    // screen over the Live and Render buttons, on every card with an input
    for (const path of ['effects/reverb', 'effects/vocoder', 'effects/dynamic_eq', 'analysis/key_detect', 'utilities/peak_meter']) {
      const html = renderCard(cards.find((c) => c.path === path)!), slot = /<div class="dap-idle-actions" data-idle-actions(?:="")?>(.*?)<\/div><\/div>/.exec(html)?.[1] ?? '';
      const row = html.indexOf('class="dap-routing"'), screen = html.indexOf('class="dap-screen"');
      expect(`${path} ${slot.includes('data-card-input')} ${row < 0 || row < screen} ${/Gain compensation/.test(html) === html.includes('data-match')}`).toBe(`${path} true true true`);
    }
    for (const path of ['utilities/peak_meter', 'utilities/loudness_match', 'utilities/legato_filter', 'analysis/fft', 'analysis/correlation_meter', 'analysis/key_detect', 'analysis/tempo_detect'])
      expect(`${path} ${has(path)}`).toBe(`${path} false,false`);
  });

  // Requested 2026-12-05 (EDM modules): the sidechain compressor, the vocoder and the envelope follower take a second
  // recording as their key; the others have no key picker.
  test('the keyed cards have a key picker beside their input', () => {
    const key = (path: string) => /data-card-key/.test(renderCard(cards.find((c) => c.path === path)!)) && /data-card-input/.test(renderCard(cards.find((c) => c.path === path)!));
    for (const path of ['effects/sidechain_compressor', 'effects/vocoder', 'modulators/envelope_follower']) expect(`${path} ${key(path)}`).toBe(`${path} true`);
    for (const path of ['effects/multiband_compressor', 'effects/reverb', 'modulators/step_gate']) expect(`${path} ${key(path)}`).toBe(`${path} false`);
  });

  test('tape_stop and stutter switch their on/off parameters; step_gate has a restart button and no pattern switch', () => {
    const html = (path: string) => renderCard(cards.find((c) => c.path === path)!);
    expect(html('effects/tape_stop')).toMatch(/type="checkbox" role="switch" id="effects-tape_stop-stop" data-param="stop"/);
    expect(html('effects/stutter')).toMatch(/type="checkbox" role="switch" id="effects-stutter-active" data-param="active"/);
    expect(html('modulators/step_gate')).toContain('data-event="restart"');
    expect(html('modulators/step_gate')).not.toContain('data-auto');
    expect(html('modulators/envelope')).toContain('data-auto');
  });

  // Requested 2026-12-05: every compressor curve says what it shows.
  test('each dynamics curve has a caption', () => {
    for (const [path, n] of [['effects/multiband_compressor', 3], ['effects/limiter', 1]] as const) {
      const html = renderCard(cards.find((c) => c.path === path)!);
      expect([...html.matchAll(/data-kind="dynamics"/g)].length).toBe(n);
      expect([...html.matchAll(/<figcaption>/g)].length).toBe(n);
    }
  });

  // Requested 2026-12-05: descriptions say what a module does; the footer credits where it comes from.
  // The page does not name the synthesizer the ports come from (requested 2026-12-05 and 2026-12-06).
  test('no card description and not the page names Vital', () => {
    for (const card of cards) expect(`${card.path}: ${card.description}`).not.toMatch(/vital/i);
    expect(readFileSync(join(root, 'site/index.html'), 'utf8')).not.toMatch(/vital/i);
  });

  // Requested 2026-12-05: knobs grouped by meaning (plans/2026-12-05_22-48_card-ux.md, M1).
  test('a module with a layout shows every control once, inside a named group, and groups only its parameters', () => {
    for (const card of cards.filter((c) => c.processor)) {
      const names = grouped(card.processor!.spec.name);
      if (!names) continue;
      const params = new Set(card.processor!.spec.params.map((p) => p.name));
      for (const n of names) expect(`${card.path}.${n} ${params.has(n)}`).toBe(`${card.path}.${n} true`);
      const { rack } = controls(card), shown = [...rack.matchAll(/data-param="([^"]+)"/g)].map((m) => m[1]);
      const outside = rack.replace(/<fieldset class="dap-group"[^>]*>[\s\S]*?<\/fieldset>/g, '');
      expect(`${card.path}: ${[...outside.matchAll(/data-param="([^"]+)"/g)].map((m) => m[1]).join(',')}`).toBe(`${card.path}: `);
      expect(`${card.path}: ${rack.includes('<legend>More</legend>')} ${new Set(shown).size === shown.length}`).toBe(`${card.path}: false true`);
    }
  });

  // Requested 2026-12-05: the charts are the controls (plans/2026-12-05_22-48_card-ux.md, M2).
  test('the dynamics and EQ cards edit their views; parametric_eq picks a band and draws its own response', () => {
    const html = (path: string) => renderCard(cards.find((c) => c.path === path)!);
    for (const path of ['effects/multiband_compressor', 'effects/limiter', 'effects/sidechain_compressor', 'effects/dynamic_eq', 'effects/parametric_eq', 'effects/reverb', 'effects/equalizer']) {
      const h = html(path);
      expect(`${path} ${h.includes('class="envelope"')} ${h.includes('data-readonly')}`).toBe(`${path} true false`);
    }
    const tabs = (path: string) => [...html(path).matchAll(/data-band-select[\s\S]*?<\/div>/g)][0]![0].match(/value="[^"]*"/g)!.join(' ');
    expect(tabs('effects/parametric_eq')).toBe(Array.from({ length: 8 }, (_, k) => `value="Band ${k + 1}"`).join(' '));
    // Requested 2026-12-06: the equalizer and the dynamic EQ get the same tabs, over its bands and over its groups; each
    // tab names a group of the card (src/ui/layouts.ts), which selectGroup shows.
    expect(tabs('effects/equalizer')).toBe('value="Low" value="Mid" value="High"');
    expect(tabs('effects/dynamic_eq')).toBe('value="Band" value="Dynamics" value="Detector"');
    for (const path of ['effects/parametric_eq', 'effects/equalizer', 'effects/dynamic_eq'])
      for (const [, title] of tabs(path).matchAll(/value="([^"]*)"/g)) expect(`${path} ${html(path).includes(`data-group="${title}"`)}`).toBe(`${path} true`);
    for (const path of ['effects/parametric_eq', 'effects/equalizer', ...['svf', 'ladder', 'diode', 'dirty', 'sallen_key', 'phaser', 'comb'].map((f) => `filters/${f}_filter`)]) expect(`${path} ${html(path).includes('data-measured-response')}`).toBe(`${path} true`);
  });

  test("the site's own views: transfer curves, the step grid, the vowel pad and the LFO shape", () => {
    const html = (path: string) => renderCard(cards.find((c) => c.path === path)!);
    for (const path of ['effects/clipper', 'effects/adaa_saturate', 'effects/distortion']) expect(`${path} ${html(path).includes('class="dap-transfer"')}`).toBe(`${path} true`);
    expect(html('modulators/step_gate').match(/class="dap-step"/g)!.length).toBe(16);
    expect(html('filters/formant_filter')).toContain('data-xy');
    for (const path of ['modulators/synth_lfo', 'modulators/random_lfo']) expect(`${path} ${html(path).includes('data-shape')}`).toBe(`${path} true`);
  });

  // A module exported as `export const x: Processor = {` (sample_source) showed its first doc comment, a helper's
  // ("Throws unless ..."), until describe() matched the export without its ` =` (2026-12-06).
  test("each card describes its module from the export's own doc comment", () => {
    expect(cards.find((c) => c.path === 'producers/sample_source')!.description).toStartWith('Sample player');
  });

  // Requested 2026-12-06: the sections as big links, a section as its modules' links, a module as its card, each
  // view in a template until its route shows it.
  test('the browser links every section and every module by its route, and holds each card in a template', () => {
    const { browser } = renderBrowser(cards);
    const views = [...browser.matchAll(/<template data-view="([^"]*)"/g)].map((m) => m[1]);
    for (const card of cards) {
      expect(browser).toContain(`href="#/${card.path}"`);
      expect(views).toContain(card.path);
    }
    for (const g of new Set(cards.map((c) => c.group))) {
      expect(browser).toContain(`href="#/${g}"`);
      expect(views).toContain(g);
    }
    // each section card has a See all link, and its badges link their modules (requested 2026-12-06)
    const home = browser.slice(0, browser.indexOf('<template'));
    for (const g of new Set(cards.map((c) => c.group))) expect(home).toContain(`class="btn dap-see-all" data-size="sm" href="#/${g}"`);
    for (const card of cards) expect(home).toContain(`<a class="badge" data-variant="secondary" href="#/${card.path}" data-router-link>`);
    // each module has its own picture, in front of its link and its card's title (requested 2026-12-06)
    for (const card of cards) expect(`${card.path} ${(MODULE_ICONS[card.path] ?? '').length > 0}`).toBe(`${card.path} true`);
    expect(new Set(cards.map((c) => MODULE_ICONS[c.path])).size).toBe(cards.length);
    expect(browser.match(/class="dap-module-icon"/g)!.length).toBe(cards.length);
    // the oscillators' cards have the pattern switch, on by default
    for (const card of cards.filter((c) => c.group === 'producers' && OSCILLATORS.has(c.name)))
      expect(renderCard(card)).toMatch(new RegExp(`<input [^>]*data-auto[^>]*checked[^>]*><label for="producers-${card.name}-auto">pattern pulsed</label>`));
    // a section's picture sits between Back and the title, hidden until its view shows, and in front of each menu
    // link of the header (requested 2026-12-07)
    const { index } = renderBrowser(cards);
    const head = browser.slice(browser.indexOf('<header'), browser.indexOf('</header>'));
    for (const g of new Set(cards.map((c) => c.group))) {
      expect(head).toContain(`data-head-icon="${g}" hidden>${SECTION_ICONS[g]}</svg><`);
      expect(index).toMatch(new RegExp(`href="#/${g}" data-router-link><svg class="dap-section-icon dap-nav-icon"[^>]*>`));
    }
    expect(head.indexOf('data-back')).toBeLessThan(head.indexOf('data-head-icon'));
    expect(head.lastIndexOf('data-head-icon')).toBeLessThan(head.indexOf('<h2'));
    // each module link carries a Demo button (requested 2026-12-06)
    expect(browser.match(/class="btn dap-demo"/g)!.length).toBe(cards.length);
    // the page starts on the sections: no card's controls outside a template
    expect(browser.replace(/<template[\s\S]*?<\/template>/g, '')).not.toContain('class="card dap-card"');
  });
});
