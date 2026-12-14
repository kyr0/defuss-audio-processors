import { readPack } from 'defuss-music-workstation';
import { lm1Spec, lm1Recording, lm1Capacity } from 'defuss-music-workstation/dap';
import { d as defineProcessor } from '../processor-BqWJ3tgZ.js';
import '../live-YbiKcUuE.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DK5myeUe.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';

const base = defineProcessor(lm1Spec);
const sized = (options, sampleRate) => options.sample && options.capacity === void 0 ? { ...options, capacity: lm1Capacity(options.sample, sampleRate) } : options;
const lm1 = {
  ...base,
  render: (options) => base.render(sized(options, options.sampleRate)),
  live: (context, options = {}) => base.live(context, sized(options, context.sampleRate))
};
const { spec, load, render, live } = lm1;
const lm1Collection = (bytes, sampleRate = 48e3) => lm1Recording(readPack(bytes), sampleRate);

export { live, lm1, lm1Collection, load, render, spec };
