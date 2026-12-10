import { d as defineProcessor } from '../processor-DjTa4kUr.js';
import '../offline-BMOTut6P.js';
import '../spec-Bbndk8nJ.js';
import '../rack-n46v95C5.js';
import '../voice-BN2GhCh6.js';
import '../rings-Beh1ngaQ.js';

const phaserFilter = defineProcessor({
  name: "phaser_filter",
  wasm: new URL("../../wasm/filters/phaser_filter.wasm", import.meta.url),
  params: [
    { name: "cutoff", default: 60, min: 8, max: 136, unit: "note" },
    { name: "resonance", default: 0.5, min: 0, max: 1 },
    { name: "drive", default: 0, min: 0, max: 36, unit: "dB" },
    { name: "blend", default: 0, min: 0, max: 2 },
    { name: "style", default: 0, min: 0, max: 1, values: ["positive", "negative"] },
    { name: "clean", default: 0, min: 0, max: 1, values: ["off", "on"] },
    { name: "oversampling", default: 1, min: 0, max: 2, values: ["1x", "2x", "4x"] }
  ]
});
const { spec, load, render, live } = phaserFilter;

export { live, load, phaserFilter, render, spec };
