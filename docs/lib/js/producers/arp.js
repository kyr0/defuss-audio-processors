import { S as SCALES, K as KEYS } from '../transform-DBLdYLBj.js';
import { d as defineProcessor } from '../processor-BqWJ3tgZ.js';
import '../live-YbiKcUuE.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DK5myeUe.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const ARP_TYPES = [
  "up",
  "down",
  "up down",
  "down up",
  "up down repeat",
  "down up repeat",
  "converge",
  "diverge",
  "converge diverge",
  "pinky up",
  "pinky up down",
  "thumb up",
  "thumb up down",
  "random",
  "random walk"
];
const ARP_DIVISIONS = [
  "1/1D",
  "1/1",
  "1/2D",
  "1/1T",
  "1/2",
  "1/4D",
  "1/2T",
  "1/4",
  "1/8D",
  "1/4T",
  "1/8",
  "1/16D",
  "1/8T",
  "1/16",
  "1/32D",
  "1/16T",
  "1/32",
  "1/32T"
];
const ARP_BEATS = [6, 4, 3, 8 / 3, 2, 1.5, 4 / 3, 1, 0.75, 2 / 3, 0.5, 0.375, 1 / 3, 0.25, 0.1875, 1 / 6, 0.125, 1 / 12];
const RANGE_PARAMS = [
  { name: "from", default: 0, min: -1e6, max: 1e6 },
  { name: "to", default: 3, min: -1e6, max: 1e6 },
  { name: "step", default: 1, min: 1e-6, max: 1e6 }
];
const PATTERN_PARAMS = [
  { name: "type", default: 0, min: 0, max: ARP_TYPES.length - 1, values: ARP_TYPES },
  { name: "bpm", default: 128, min: 20, max: 999, unit: "bpm" },
  { name: "division", default: 13, min: 0, max: ARP_DIVISIONS.length - 1, values: ARP_DIVISIONS },
  { name: "seed", default: 0, min: 0, max: 16777215 }
];
const ARP_KEYS = KEYS;
const ARP_SCALES = ["off", ...SCALES.map((s) => s.name)];
const arp = defineProcessor({
  name: "arp",
  wasm: new URL("../../wasm/producers/arp.wasm", import.meta.url),
  inputs: 0,
  outputs: 2,
  params: [
    ...RANGE_PARAMS,
    ...PATTERN_PARAMS,
    { name: "restart", default: 0, min: 0, max: 1 },
    { name: "key", default: 0, min: 0, max: ARP_KEYS.length - 1, values: ARP_KEYS },
    { name: "scale", default: 0, min: 0, max: ARP_SCALES.length - 1, values: ARP_SCALES },
    { name: "octave", default: 0, min: -4, max: 4 }
  ]
});
const { spec, load, render, live } = arp;

export { ARP_BEATS, ARP_DIVISIONS, ARP_KEYS, ARP_SCALES, ARP_TYPES, PATTERN_PARAMS, RANGE_PARAMS, arp, live, load, render, spec };
