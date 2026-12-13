// SPDX-License-Identifier: AGPL-3.0-only
/** The DM-909's and DM-808's faces for a defuss-audio-processors view (a module card or a patch window): the machine's
 * voice strips in its panel order, each with its name plate, its knobs and the pads that strike its instruments, and
 * the 808's selector switches. Markup only, as an HTML string, so this package needs no JSX runtime: the host's view
 * binder gives it behaviour, because every knob and switch input carries `data-param` (a parameter of src/dap.ts's
 * spec, set as the host sets its own knobs) and every pad `data-event` with a velocity (a trigger the host sends).
 * The knobs use defuss-shadcn's knob markup, which the host's page already runs. Styles: src/dap-ui.css (defuss-drum-machine/dap/ui.css).
 * VERIFIED: tests/dap-ui.test.mjs checks that every parameter of both specs has exactly one control. */
import { dm808Spec, dm909Spec } from "./dap.js";
/** The 909's panel, left to right (docs/dm909/voices.ts VOICES). */
const STRIPS909 = [
    { name: "Bass drum", knobs: [["bdTune", "Tune"], ["bdLevel", "Level"], ["bdAttack", "Attack"], ["bdDecay", "Decay"]], pads: [["kick", "BD"]] },
    { name: "Snare drum", knobs: [["sdTune", "Tune"], ["sdLevel", "Level"], ["sdTone", "Tone"], ["sdSnappy", "Snappy"]], pads: [["snare", "SD"]] },
    { name: "Low tom", knobs: [["ltTune", "Tune"], ["ltLevel", "Level"], ["ltDecay", "Decay"]], pads: [["lowTom", "LT"]] },
    { name: "Mid tom", knobs: [["mtTune", "Tune"], ["mtLevel", "Level"], ["mtDecay", "Decay"]], pads: [["midTom", "MT"]] },
    { name: "High tom", knobs: [["htTune", "Tune"], ["htLevel", "Level"], ["htDecay", "Decay"]], pads: [["highTom", "HT"]] },
    { name: "Rim shot", knobs: [["rsLevel", "Level"]], pads: [["rim", "RS"]] },
    { name: "Hand clap", knobs: [["hcLevel", "Level"]], pads: [["clap", "CP"]] },
    { name: "Hi-hat", knobs: [["hhLevel", "Level"], ["chDecay", "CH decay"], ["ohDecay", "OH decay"]], pads: [["closedHat", "CH"], ["openHat", "OH"]] },
    { name: "Crash", knobs: [["crLevel", "Level"], ["crTune", "Tune"]], pads: [["crash", "CR"]] },
    { name: "Ride", knobs: [["rdLevel", "Level"], ["rdTune", "Tune"]], pads: [["ride", "RD"]] },
    { name: "Master", knobs: [["volume", "Volume"]], pads: [] },
];
/** The 808's panel, left to right, its selectors under the voices they switch. */
const STRIPS808 = [
    { name: "Accent", knobs: [["accent", "Level"]], pads: [] },
    { name: "Bass drum", knobs: [["bdLevel", "Level"], ["bdTone", "Tone"], ["bdDecay", "Decay"]], pads: [["bd", "BD"]] },
    { name: "Snare drum", knobs: [["sdLevel", "Level"], ["sdTone", "Tone"], ["sdSnappy", "Snappy"]], pads: [["sd", "SD"]] },
    { name: "Low tom · conga", knobs: [["ltLevel", "Level"], ["ltTuning", "Tuning"]], pads: [["lt", "LT"]], switches: [["lc", "conga"]] },
    { name: "Mid tom · conga", knobs: [["mtLevel", "Level"], ["mtTuning", "Tuning"]], pads: [["mt", "MT"]], switches: [["mc", "conga"]] },
    { name: "High tom · conga", knobs: [["htLevel", "Level"], ["htTuning", "Tuning"]], pads: [["ht", "HT"]], switches: [["hc", "conga"]] },
    { name: "Rim shot · claves", knobs: [["rsLevel", "Level"]], pads: [["rs", "RS"]], switches: [["cl", "claves"]] },
    { name: "Hand clap · maracas", knobs: [["cpLevel", "Level"]], pads: [["cp", "CP"]], switches: [["ma", "maracas"]] },
    { name: "Cowbell", knobs: [["cbLevel", "Level"]], pads: [["cb", "CB"]] },
    { name: "Cymbal", knobs: [["cyLevel", "Level"], ["cyTone", "Tone"], ["cyDecay", "Decay"]], pads: [["cy", "CY"]] },
    { name: "Open hi-hat", knobs: [["ohLevel", "Level"], ["ohDecay", "Decay"]], pads: [["oh", "OH"]] },
    { name: "Closed hi-hat", knobs: [["chLevel", "Level"]], pads: [["ch", "CH"]] },
    { name: "Master", knobs: [["volume", "Volume"]], pads: [] },
];
/** The velocity a pad strikes with: the 909's full accent; on the 808 below its accent (101), as an unaccented step. */
const PAD_VELOCITY = { dm909: 127, dm808: 100 };
const esc = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function knob(id, spec, [param, label]) {
    const p = spec.params.find((q) => q.name === param);
    if (!p)
        throw new Error(`${spec.name}: no parameter ${param}`);
    const input = `${id}-${param}`;
    return `<div class="knob" data-size="sm" data-scale="linear" data-format="percent" data-default="${p.default}">`
        + `<input class="knob-input" type="range" id="${esc(input)}" name="${param}" data-param="${param}" min="0" max="1" step="any" value="${p.default}" />`
        + `<label class="knob-label" for="${esc(input)}">${esc(label)}</label><output class="knob-value" for="${esc(input)}">${p.default}</output></div>`;
}
function face(id, spec, model, strips) {
    const velocity = PAD_VELOCITY[spec.name];
    const strip = (s) => `<div class="dmx-voice">`
        + `<div class="dmx-knobs">${s.knobs.map((k) => knob(id, spec, k)).join("")}</div>`
        + (s.switches ?? []).map(([param, label]) => `<div class="dmx-switch"><input class="switch" type="checkbox" role="switch" id="${esc(`${id}-${param}`)}" data-param="${param}" /><label for="${esc(`${id}-${param}`)}">${esc(label)}</label></div>`).join("")
        + `<div class="dmx-foot"><span class="dmx-name">${esc(s.name)}</span>`
        + (s.pads.length ? `<span class="dmx-pads">${s.pads.map(([param, label]) => `<button type="button" class="dmx-pad" data-event="${param}" data-value="${velocity}" aria-label="Play ${esc(label)}">${esc(label)}</button>`).join("")}</span>` : "")
        + `</div></div>`;
    return `<figure class="dmx-machine" data-machine="${spec.name}"><div class="dmx-plate"><span class="dmx-wordmark">defuss<b>${model}</b></span></div>`
        + `<div class="dmx-voices">${strips.map(strip).join("")}</div>`
        + `<figcaption>The ${model}'s voice board: its knobs, and pads that strike each instrument (MIDI: General MIDI drum notes)</figcaption></figure>`;
}
/** The 909's face for the view with id prefix `id`. */
export const figures909 = (id) => face(id, dm909Spec, "DM-909", STRIPS909);
/** The 808's face for the view with id prefix `id`. */
export const figures808 = (id) => face(id, dm808Spec, "DM-808", STRIPS808);
/** The parameters each face shows, for a host that shows the rest itself (none: every parameter is on the face). */
export const FACE_PARAMS = {
    dm909: STRIPS909.flatMap((s) => [...s.knobs.map(([p]) => p), ...s.pads.map(([p]) => p)]),
    dm808: STRIPS808.flatMap((s) => [...s.knobs.map(([p]) => p), ...s.pads.map(([p]) => p), ...(s.switches ?? []).map(([p]) => p)]),
};
