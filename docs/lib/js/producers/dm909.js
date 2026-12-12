import { dm909Spec } from 'defuss-drum-machine/dap';
import { d as defineProcessor } from '../processor-DKFhQ507.js';
import '../live-BORy8PKv.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-Bwm4_Iyk.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const dm909 = defineProcessor(dm909Spec);
const { spec, load, render, live } = dm909;

export { dm909, live, load, render, spec };
