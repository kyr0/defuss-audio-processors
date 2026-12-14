import { d as defineProcessor } from '../processor-BqWJ3tgZ.js';
import { RANGE_PARAMS, PATTERN_PARAMS } from './arp.js';
import '../live-YbiKcUuE.js';
import '../offline-VXfuVNh3.js';
import '../spec-Bbndk8nJ.js';
import '../protocol-BsO-_d7a.js';
import '../rings-DK5myeUe.js';
import '../curve-Dg1i1S5q.js';
import '../rack-Ch47PtQT.js';
import '../voice-BN2GhCh6.js';
import '../transform-DBLdYLBj.js';

const POINTS = 16;
const DEFAULT_POINTS = [{ time: 0, value: 0 }, { time: 2, value: 1 }];
const point = (i) => {
  const d = DEFAULT_POINTS[i] ?? { time: 4, value: 0 };
  return [
    { name: `point${i + 1}Time`, default: d.time, min: 0, max: 1024, unit: "beats" },
    { name: `point${i + 1}Value`, default: d.value, min: 0, max: 1 },
    { name: `point${i + 1}Curve`, default: 0, min: -1, max: 1 }
  ];
};
const parameterProducer = defineProcessor({
  name: "parameter_producer",
  wasm: new URL("../../wasm/producers/parameter_producer.wasm", import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [
    { name: "modulationType", default: 0, min: 0, max: 1, values: ["arp", "parametric envelope"] },
    ...RANGE_PARAMS,
    ...PATTERN_PARAMS,
    { name: "quantize", default: 1, min: 0, max: 1, values: ["off", "on"] },
    { name: "loop", default: 4, min: 0.0625, max: 1024, unit: "beats" },
    { name: "points", default: 2, min: 1, max: POINTS },
    ...Array.from({ length: POINTS }, (_, i) => point(i)).flat(),
    { name: "restart", default: 0, min: 0, max: 1 }
  ]
});
const { spec, load, render, live } = parameterProducer;
function envelopePoints(points, frame = 0) {
  if (points.length < 1 || points.length > POINTS) throw new RangeError("envelopePoints: 1 to 16 points");
  return [{ frame, param: "points", value: points.length }, ...points.flatMap((p, i) => [
    { frame, param: `point${i + 1}Time`, value: p.time },
    { frame, param: `point${i + 1}Value`, value: p.value },
    { frame, param: `point${i + 1}Curve`, value: p.curve ?? 0 }
  ])];
}

export { envelopePoints, live, load, parameterProducer, render, spec };
