import { specs } from 'defuss-reverb/bank';
import { wasmURL } from 'defuss-reverb/graph';
import { midiEvent } from 'defuss-reverb/midi';
import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const defussReverb = defineProcessor({
  name: "defuss_reverb",
  // the SIMD build: every module of this package needs Wasm SIMD
  wasm: wasmURL("simd"),
  inputs: 2,
  outputs: 2,
  params: specs,
  // defuss-reverb's own map (its docs/host-contract.md MIDI table), on every channel
  midi: (data) => {
    const e = midiEvent(data, 0);
    return e ? [{ param: e.param, value: e.value }] : [];
  }
});
const { spec, load, render, live } = defussReverb;

export { defussReverb, live, load, render, spec };
