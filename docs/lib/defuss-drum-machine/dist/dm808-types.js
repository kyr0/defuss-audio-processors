/** Hardware voice/mask order. Alternate sounds use the five physical selector switches. */
export const VOICES808 = ["bd", "sd", "lt", "mt", "ht", "rs", "cp", "cb", "cy", "oh", "ch"];
export const ACCENT808 = 1 << 11;
export const KNOBS808 = [
    "accent", "bdLevel", "bdTone", "bdDecay", "sdLevel", "sdTone", "sdSnappy",
    "ltLevel", "ltTuning", "mtLevel", "mtTuning", "htLevel", "htTuning",
    "rsLevel", "cpLevel", "cbLevel", "cyLevel", "cyTone", "cyDecay",
    "ohLevel", "ohDecay", "chLevel", "volume",
];
export const SWITCHES808 = ["lc", "mc", "hc", "cl", "ma"];
const shared = (voice, name, on) => ({ voice, selector: { name, on } });
/** General MIDI percussion notes of the default MIDI mode, answered on any channel. Congas, claves and maracas share a
 * channel with the toms, rim shot and clap: their notes set that channel's selector switch first, as the panel switch
 * would, and the tom, rim shot and clap notes set it back. VERIFIED: tests/midi.test.mjs renders each note identical
 * to the explicit switch and hit commands. */
export const GM808 = {
    35: { voice: "bd" }, 36: { voice: "bd" }, 37: shared("rs", "cl", false), 38: { voice: "sd" }, 39: shared("cp", "ma", false),
    40: { voice: "sd" }, 41: shared("lt", "lc", false), 42: { voice: "ch" }, 43: shared("lt", "lc", false), 44: { voice: "ch" },
    45: shared("mt", "mc", false), 46: { voice: "oh" }, 47: shared("mt", "mc", false), 48: shared("ht", "hc", false),
    49: { voice: "cy" }, 50: shared("ht", "hc", false), 51: { voice: "cy" }, 56: { voice: "cb" }, 57: { voice: "cy" },
    59: { voice: "cy" }, 62: shared("ht", "hc", true), 63: shared("mt", "mc", true), 64: shared("lt", "lc", true),
    70: shared("cp", "ma", true), 75: shared("rs", "cl", true),
};
/** A note-on velocity from this value up plays the hit accented. The hardware accent is one common level per trigger,
 * so velocity has two outcomes. 101 is this project's choice (about the upper fifth of the range), not a standard.
 * VERIFIED: tests/midi.test.mjs plays 100 unaccented and 101 accented. */
export const ACCENT808_VELOCITY = 101;
export const PANEL808 = ["mode", "instrument", "autoFill", "variation", "prescale", "ifB",
    "run", "fill", "clear", "resetStart", "externalClock", "clock", "tempo", "reset"];
/** Bits in a timestamped rear-panel transition. Trigger voltages are represented as logical levels. */
export const REAR808 = { cowbell: 1, clapMaracas: 2, accent: 4, run: 8, clock: 16 };
export const STOCK808_SHA1 = "eddac7af6396c3f220914d9cad2c9e398872b034";
export function range(value, min, max, label, integer = true) {
    if (!Number.isFinite(value) || (integer && !Number.isInteger(value)) || value < min || value > max)
        throw new RangeError(label + " outside " + min + ".." + max);
    return value;
}
function index(values, key) {
    const pos = values.indexOf(key);
    if (pos < 0)
        throw new RangeError("Unknown 808 control: " + String(key));
    return pos;
}
function bit(value) {
    if (typeof value !== "boolean")
        throw new TypeError("Expected boolean");
    return Number(value);
}
export function checkRam808(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length !== 4096 || bytes.some((b) => b > 15))
        throw new RangeError("DM-808 RAM requires 4096 four-bit cells");
}
const panelMax = [5, 11, 5, 2, 3, 1, 1, 1, 1, 1, 1, 1];
export function prepare808(cmd) {
    switch (cmd.type) {
        case "hit":
            return { op: 0, a: index(VOICES808, cmd.voice), b: bit(cmd.accent ?? false), value: 0 };
        case "knob":
            return { op: 1, a: index(KNOBS808, cmd.knob), b: 0, value: range(cmd.value, 0, 1, cmd.knob, false) };
        case "switch":
            return { op: 2, a: index(SWITCHES808, cmd.name), b: bit(cmd.on), value: 0 };
        case "panel": {
            const field = index(PANEL808, cmd.name);
            const reset = cmd.name === "reset";
            const value = cmd.name === "tempo" ? range(cmd.value, 20, 400, cmd.name, false)
                : range(cmd.value, 0, reset ? 1 : panelMax[field], cmd.name);
            // The ABI reserves selector 13 for matrix keys, and selector 14 for power-on reset.
            return { op: 3, a: reset ? 14 : field, b: 0, value };
        }
        case "pedal":
            return { op: 3, a: 15 + index(["startStop", "fill"], cmd.name), b: 0, value: bit(cmd.down) };
        case "key":
            return { op: 3, a: 13, b: range(cmd.step, 0, 15, "step"), value: bit(cmd.down) };
        case "pattern": {
            const { slot, variation, first, second = [], prescale = 2 } = cmd;
            range(slot, 0, 15, "pattern slot");
            range(variation, 0, 1, "pattern variation");
            range(prescale, 0, 3, "pre-scale");
            range(first.length, 1, 16, "first part length");
            range(second.length, 0, 16, "second part length");
            const masks = Uint16Array.from([...first, ...second], (m) => range(m, 0, 0xfff, "instrument mask"));
            return { masks, slot, variation, len1: first.length, len2: second.length, prescale };
        }
        case "midi": {
            const bytes = Array.from(cmd.bytes, (byte) => range(byte, 0, 255, "MIDI byte"));
            const [status, note, velocity] = bytes;
            const gm = bytes.length === 3 && (status & 0xf0) === 0x90 && velocity > 0 && velocity < 128 ? GM808[note] : undefined;
            if (!gm)
                return { batch: [] };
            const hit = prepare808({ type: "hit", voice: gm.voice, accent: velocity >= ACCENT808_VELOCITY });
            return { batch: gm.selector ? [prepare808({ type: "switch", ...gm.selector }), hit] : [hit] };
        }
        default:
            throw new TypeError("Unknown DM-808 command");
    }
}
