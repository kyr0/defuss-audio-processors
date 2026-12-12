import { dm808Spec } from 'defuss-drum-machine/dap';
import { d as defineProcessor } from '../processor-CxasyaSN.js';
import '../offline-CW7qLl7o.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DeOlI-Em.js';
import '../curve-Dg1i1S5q.js';
import '../rack-DcZp0YL6.js';
import '../voice-BN2GhCh6.js';

const dm808 = defineProcessor(dm808Spec);
const { spec, load, render, live } = dm808;

export { dm808, live, load, render, spec };
