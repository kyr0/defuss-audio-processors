import { l as load, c as capacitySeconds, r as render } from './offline-CW7qLl7o.js';
import { D as DSP, G as GRAPH_INPUT, a as GRAPH_OUTPUT, R as RACK, b as RACK_COURIER, c as RACK_PLAYING } from './protocol-BsO-_d7a.js';
import { a as audioRings, c as controlRing, s as statusBuffer, C as Control, F as FIRST_FRAME, b as CLOSED } from './rings-DeOlI-Em.js';
import { b as bakeCurve } from './curve-Dg1i1S5q.js';
import { c as compileRack, m as meterChannels, t as telemetryOf } from './rack-DcZp0YL6.js';
import { p as paramId } from './spec-Bbndk8nJ.js';

const installed = /* @__PURE__ */ new WeakMap();
let racks = 0;
function install(context) {
  let done = installed.get(context);
  if (!done) {
    if (typeof SharedArrayBuffer === "undefined" || globalThis.crossOriginIsolated === false)
      return Promise.reject(new Error("live processing needs a cross-origin-isolated page (COOP + COEP headers)"));
    done = context.audioWorklet.addModule(new URL("./worklet.js", import.meta.url));
    installed.set(context, done);
    done.catch(() => installed.delete(context));
  }
  return done;
}
async function live(spec, context, options = {}) {
  const channels = options.channels ?? 2;
  const inputs = spec.inputs ?? channels;
  const outputs = spec.outputs ?? channels;
  const input = options.input ?? (inputs ? audioRings(inputs, options.frames) : []);
  const output = options.output ?? audioRings(outputs, options.frames);
  if (input.length !== inputs || output.length !== outputs)
    throw new RangeError(`${spec.name}: needs ${inputs} input and ${outputs} output ring(s)`);
  const params = Object.entries(options.params ?? {}).map(([n, v]) => [paramId(spec, n, v), v]);
  const [module] = await Promise.all([load(spec), install(context)]);
  const control = controlRing();
  const status = statusBuffer();
  const processorOptions = {
    module,
    channels,
    capacity: capacitySeconds(spec, options.capacity),
    params,
    input,
    output,
    control,
    status,
    sample: options.sample
  };
  const node = new AudioWorkletNode(context, DSP, { numberOfInputs: 1, numberOfOutputs: 0, processorOptions });
  const waiting = [];
  node.port.onmessage = ({ data }) => {
    const call = waiting.shift();
    if (data.error === void 0) call?.resolve(data.frame);
    else call?.reject(new RangeError(`${spec.name}: ${data.error}`));
  };
  const loadSample = (sample) => new Promise((resolve, reject) => {
    const channels2 = sample.channels.map((c) => c.slice());
    const message = { sample: { sampleRate: sample.sampleRate, channels: channels2 } };
    node.port.postMessage(message, channels2.map((c) => c.buffer));
    waiting.push({ resolve, reject });
  });
  const controls = new Control(spec, control, status, options.params);
  const modulate = (name, ring, range, how) => {
    const id = paramId(spec, name, 0), p = spec.params.find((q) => q.name === name);
    const base = options.params?.[name] ?? p.default;
    const message = { modulate: { id, ring, base, range: range ?? { min: p.min, max: p.max, scale: { kind: "linear" } }, ...how ? { options: how } : {} } };
    node.port.postMessage(message);
  };
  const counters = new Float64Array(status);
  return {
    node,
    input,
    output,
    control: controls,
    loadSample,
    modulate,
    close: closer(node, status),
    get first() {
      return counters[FIRST_FRAME] > 0 ? counters[FIRST_FRAME] - 1 : null;
    }
  };
}
const closer = (node, status) => () => {
  new Float64Array(status)[CLOSED] = 1;
  node.disconnect();
};
function bridge(node, rings, status) {
  const counters = new Float64Array(status);
  return {
    node,
    rings,
    close: closer(node, status),
    get frames() {
      return counters[0];
    },
    get lost() {
      return counters[1];
    },
    get first() {
      return counters[FIRST_FRAME] > 0 ? counters[FIRST_FRAME] - 1 : null;
    }
  };
}
async function graphInput(context, options = {}) {
  await install(context);
  const rings = options.rings ?? audioRings(options.channels ?? 2, options.frames);
  const status = statusBuffer();
  const processorOptions = { rings, status };
  const node = new AudioWorkletNode(context, GRAPH_INPUT, {
    numberOfInputs: 1,
    numberOfOutputs: 0,
    channelCount: rings.length,
    channelCountMode: "explicit",
    processorOptions
  });
  return bridge(node, rings, status);
}
async function graphOutput(context, options) {
  await install(context);
  const status = statusBuffer();
  const processorOptions = { rings: options.rings, prefill: options.prefill ?? 256, status };
  const node = new AudioWorkletNode(context, GRAPH_OUTPUT, {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [options.rings.length],
    processorOptions
  });
  return bridge(node, options.rings, status);
}
const baked = (events) => events.map((e) => e.kind === "curve" && !("table" in e.curve) ? { ...e, curve: bakeCurve(e.curve, 1e-5) } : e);
async function liveRack(context, doc, options) {
  const compile = (d, o = {}) => {
    const compensate = o.compensate ?? options.compensate;
    return compileRack(d, { processors: o.processors ?? options.processors, ...compensate === void 0 ? {} : { compensate }, ...options.assets ? { assets: options.assets } : {}, sampleRate: context.sampleRate, maxBlockFrames: 128 });
  };
  const [plan] = await Promise.all([compile(doc), install(context)]);
  const entry = (p) => {
    const layout = p.nodes.map((n) => [n.id, meterChannels(n)]), meters = new SharedArrayBuffer(4 * layout.reduce((s, [, n]) => s + n, 0));
    const readings = p.nodes.filter((n) => telemetryOf(n).length).map((n) => [n.id, telemetryOf(n).map((t) => t.name)]);
    const telemetry = new SharedArrayBuffer(4 * readings.reduce((s, [, names]) => s + names.length, 0));
    return { latency: p.outputLatencyFrames, layout, peaks: new Float32Array(meters), meters, readings, values: new Float32Array(telemetry), telemetry };
  };
  const revisions = /* @__PURE__ */ new Map([[0, entry(plan)]]);
  const key = racks++, status = statusBuffer(), processorOptions = { key, plan, events: baked(options.events ?? []), status, meters: revisions.get(0).meters, telemetry: revisions.get(0).telemetry };
  const node = new AudioWorkletNode(context, RACK, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    channelCount: 2,
    channelCountMode: "explicit",
    channelInterpretation: "discrete",
    processorOptions
  });
  const waiting = /* @__PURE__ */ new Map();
  let next = 0, revision = 0;
  node.port.onmessage = ({ data }) => {
    const call = waiting.get(data.id);
    waiting.delete(data.id);
    call?.(data);
  };
  const ask = (answer) => {
    const id = next++;
    waiting.set(id, answer);
    return id;
  };
  const counters = new Float64Array(status);
  const playing = () => {
    let now = counters[RACK_PLAYING];
    while (!revisions.has(now)) now--;
    for (const k of revisions.keys()) if (k < now) revisions.delete(k);
    return revisions.get(now);
  };
  return {
    node,
    close: closer(node, status),
    get latency() {
      return playing().latency;
    },
    get position() {
      return counters[0];
    },
    get revision() {
      return revision;
    },
    get playing() {
      return counters[RACK_PLAYING];
    },
    meters: () => {
      const { layout, peaks } = playing(), out = {};
      let k = 0;
      for (const [id, n] of layout) {
        out[id] = Array.from(peaks.subarray(k, k + n));
        k += n;
      }
      peaks.fill(0);
      return out;
    },
    telemetry: () => {
      const { readings, values } = playing(), out = {};
      let k = 0;
      for (const [id, names] of readings) out[id] = Object.fromEntries(names.map((name) => [name, values[k++]]));
      values.fill(0);
      return out;
    },
    enqueue: (events) => new Promise((resolve, reject) => {
      const message = { id: ask((r) => r.error === void 0 ? resolve(r.ok) : reject(new RangeError(r.error))), events: baked(events) };
      node.port.postMessage(message);
    }),
    replace: async (replacement, o = {}) => {
      if (counters[CLOSED]) throw new RangeError("rack: closed");
      const expected = o.revision ?? revision, p = await compile(replacement, o);
      const replace = { revision: expected, ...o.frame === void 0 ? {} : { frame: o.frame }, ...o.fade === void 0 ? {} : { fade: o.fade }, events: baked(o.events ?? []), tempo: replacement.tempo ? [...replacement.tempo] : null };
      const e = entry(p);
      return new Promise((resolve, reject) => {
        const id = ask((r) => {
          if (r.error !== void 0) return reject(new RangeError(r.error));
          if (!r.ok) return resolve({ ok: false, revision: r.revision });
          revisions.set(r.revision, e);
          revision = Math.max(revision, r.revision);
          resolve({ ok: true, revision: r.revision, frame: r.frame });
        });
        const processorOptions2 = { rack: key, id, plan: p, options: replace, meters: e.meters, telemetry: e.telemetry };
        new AudioWorkletNode(context, RACK_COURIER, { numberOfInputs: 0, numberOfOutputs: 1, processorOptions: processorOptions2 });
      });
    }
  };
}

function defineProcessor(spec) {
  return {
    spec,
    load: () => load(spec),
    render: (options) => render(spec, options),
    live: (context, options) => live(spec, context, options)
  };
}

export { graphOutput as a, defineProcessor as d, graphInput as g, install as i, liveRack as l };
