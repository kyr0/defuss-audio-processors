// SPDX-License-Identifier: AGPL-3.0-only
/** The DM-909 and DM-808 as defuss-audio-processors producers: each machine's processor description (its name, the DAP
 * build of its board, engines/dm909-dap.wasm and engines/dm808-dap.wasm, its parameters and its MIDI map), which a DAP
 * host turns into a processor with its own `defineProcessor`. This module imports nothing of defuss-audio-processors at
 * run time, so the host's single copy runs it.
 *
 * Parameters: first one trigger per instrument, whose value is a MIDI velocity (a write of 1 to 127 strikes it at its
 * frame, 0 does nothing), then the 808's five selector switches (0 off, 1 on), then the board's knobs from 0 to 1 at the
 * hardware's defaults (each machine's voiceboard.h Controls). The 909 plays its hi-hats and cymbals only from the
 * original sample ROMs, which this build does not load, so they stay silent; its seven analog voices sound. The 808
 * accents a hit from velocity 101 up (ACCENT808_VELOCITY), as its own MIDI mode does.
 *
 * MIDI: the General MIDI drum notes the machines' own MIDI modes answer (GM909, GM808), note-ons on any channel; a
 * velocity 0 note-on and every other message do nothing. An 808 conga, clave or maracas note sets its selector switch
 * first, a tom, rim shot or clap note sets it back, as GM808 says.
 * VERIFIED: tests/dap.test.mjs renders both through defuss-audio-processors. */
import { ACCENT808_VELOCITY, GM808, KNOBS808, SWITCHES808, VOICES808 } from "./dm808-types.js";
import { GM909, KNOBS, NOTES } from "./types.js";
/** The 909's instruments in trigger order (native/dap909.cpp triggerNote). */
export const TRIGGERS909 = ["kick", "rim", "snare", "clap", "lowTom", "midTom", "highTom", "closedHat", "openHat", "crash", "ride"];
/** The 909's knobs the DAP build takes, in its order (native/engine.cpp knobs): the panel's but tempo and total accent,
 * which the firmware reads and this build has none of. */
export const KNOBS909_DAP = KNOBS.filter((k) => k !== "tempo" && k !== "accent");
const default909 = (k) => (k === "volume" ? 0.7 : k.endsWith("Level") ? 0.75 : 0.5);
const default808 = (k) => (k === "volume" ? 0.7 : k.endsWith("Level") ? 0.8 : 0.5);
const velocity = { default: 0, min: 0, max: 127 };
/** A note-on's note and velocity, or null for any other message and a velocity 0 note-on. */
function noteOn(data) {
    const status = data[0] ?? 0, note = data[1] ?? -1, vel = data[2] ?? 0;
    if ((status & 0xf0) !== 0x90 || !(note >= 0 && note < 128) || !(vel > 0 && vel < 128))
        return null;
    return [note, vel];
}
export const dm909Spec = {
    name: "dm909",
    wasm: new URL("../engines/dm909-dap.wasm", import.meta.url),
    inputs: 0,
    outputs: 2,
    params: [
        ...TRIGGERS909.map((name) => ({ name, ...velocity })),
        ...KNOBS909_DAP.map((name) => ({ name, default: default909(name), min: 0, max: 1 })),
    ],
    midi: (data) => {
        const on = noteOn(data), instrument = on ? GM909[on[0]] : undefined;
        // the hats share a voice: the note chooses closed (42, 44) or open (46), as the engine's noteOn does
        return on && instrument ? [{ param: instrument, value: on[1] }] : [];
    },
};
export const dm808Spec = {
    name: "dm808",
    wasm: new URL("../engines/dm808-dap.wasm", import.meta.url),
    inputs: 0,
    outputs: 2,
    params: [
        ...VOICES808.map((name) => ({ name, ...velocity })),
        ...SWITCHES808.map((name) => ({ name, default: 0, min: 0, max: 1, values: ["off", "on"] })),
        ...KNOBS808.map((name) => ({ name, default: default808(name), min: 0, max: 1 })),
    ],
    midi: (data) => {
        const on = noteOn(data), hit = on ? GM808[on[0]] : undefined;
        if (!on || !hit)
            return [];
        const strike = { param: hit.voice, value: on[1] };
        return hit.selector ? [{ param: hit.selector.name, value: hit.selector.on ? 1 : 0 }, strike] : [strike];
    },
};
/** Velocity from which the 808 accents a hit, as its MIDI mode does. */
export { ACCENT808_VELOCITY, NOTES };
