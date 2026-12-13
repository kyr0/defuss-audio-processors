export const ROM_SPECS = {
    firmware: {
        file: "tr909_v4.ic609",
        bytes: 8192,
        sha1: "b94374e2cd6b5a6c405da4fa7793c98c0a6015c4",
    },
    hihat: {
        file: "hn61256p__c43.ic69",
        bytes: 32768,
        sha1: "22a34d603e78673bb096f5e56a8971afe14d8fee",
    },
    crash: {
        file: "hn61256p__c42.ic62",
        bytes: 32768,
        sha1: "bc730107b0c391f4879c9777a3e85f3e57f3aad6",
    },
    ride: {
        file: "hn61256p__c44.ic54",
        bytes: 32768,
        sha1: "daa54c58c7e3ae3398f125568537ec82d5bd1dfd",
    },
    factory: {
        file: "tr909_v1.ic609",
        bytes: 8192,
        sha1: "bcd754900574d1861034af8056574ffa77db3067",
    },
};
export const KNOBS = [
    "bdTune",
    "bdLevel",
    "bdAttack",
    "bdDecay",
    "sdTune",
    "sdLevel",
    "sdTone",
    "sdSnappy",
    "ltTune",
    "ltLevel",
    "ltDecay",
    "mtTune",
    "mtLevel",
    "mtDecay",
    "htTune",
    "htLevel",
    "htDecay",
    "rsLevel",
    "hcLevel",
    "hhLevel",
    "chDecay",
    "ohDecay",
    "crLevel",
    "crTune",
    "rdLevel",
    "rdTune",
    "volume",
    "tempo",
    "accent",
];
export const PANEL_KEYS = [
    "step1",
    "step2",
    "step3",
    "step4",
    "step5",
    "step6",
    "step7",
    "step8",
    "step9",
    "step10",
    "step11",
    "step12",
    "step13",
    "step14",
    "step15",
    "step16",
    "shift",
    "scale",
    null,
    "instSelect",
    "shuffleFlam",
    "lastStep",
    "stopCont",
    "start",
    "clear",
    "track1",
    "track2",
    "track3",
    "track4",
    "pattern1",
    "pattern2",
    "pattern3",
    "enterAccent",
    "tapeSync",
    "cycle",
    "availableMeas",
    "fwd",
    "back",
    "tempo",
    "extInst",
];
export const NOTES = {
    kick: 36,
    snare: 38,
    lowTom: 43,
    midTom: 47,
    highTom: 50,
    rim: 37,
    clap: 39,
    closedHat: 42,
    openHat: 46,
    crash: 49,
    ride: 51,
};
/** General MIDI percussion notes that voice mode (no firmware ROM) plays, by instrument. Note-on on any channel;
 * velocity sets the accent level. The same table as the engine's (native/engine.cpp). VERIFIED: tests/midi.test.mjs
 * renders every note here identical to the instrument's canonical note in NOTES. */
export const GM909 = {
    35: "kick", 36: "kick", 37: "rim", 38: "snare", 39: "clap", 40: "snare", 41: "lowTom", 42: "closedHat",
    43: "lowTom", 44: "closedHat", 45: "midTom", 46: "openHat", 47: "midTom", 48: "highTom", 49: "crash",
    50: "highTom", 51: "ride",
};
export function frameNumber(n, label = "frame") {
    if (!Number.isSafeInteger(n) || n < 0)
        throw new RangeError(label + " must be a nonnegative safe integer");
    return n;
}
export async function romHash(bytes) {
    const digest = await crypto.subtle.digest("SHA-1", new Uint8Array(bytes));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
export async function identifyRom(bytes) {
    const hash = await romHash(bytes);
    return Object.keys(ROM_SPECS).find((k) => ROM_SPECS[k].sha1 === hash && ROM_SPECS[k].bytes === bytes.length);
}
