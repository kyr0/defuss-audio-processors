import { l as load, a as capacitySeconds, r as render } from './offline-Xc1DnsRj.js';
import { D as DSP, G as GRAPH_INPUT, p as GRAPH_OUTPUT, h as compileRack, m as meterChannels, o as RACK, e as bakeCurve } from './rack-CLspu0Yq.js';
import { c as audioRings, d as controlRing, s as statusBuffer, C as Control, F as FIRST_FRAME, e as CLOSED } from './rings-Beh1ngaQ.js';
import { p as paramId } from './spec-Bbndk8nJ.js';

const installed = /* @__PURE__ */ new WeakMap();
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
  const modulate = (name, ring, range) => {
    const id = paramId(spec, name, 0), p = spec.params.find((q) => q.name === name);
    const base = options.params?.[name] ?? p.default;
    const message = { modulate: { id, ring, base, range: range ?? { min: p.min, max: p.max, scale: { kind: "linear" } } } };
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
  const [plan] = await Promise.all([compileRack(doc, { ...options, sampleRate: context.sampleRate, maxBlockFrames: 128 }), install(context)]);
  const status = statusBuffer(), layout = plan.nodes.map((n) => [n.id, meterChannels(n)]);
  const meters = new SharedArrayBuffer(4 * layout.reduce((s, [, n]) => s + n, 0)), peaks = new Float32Array(meters);
  const processorOptions = { plan, events: baked(options.events ?? []), status, meters };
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
  let next = 0;
  node.port.onmessage = ({ data }) => {
    const call = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error === void 0) call?.resolve(data.ok);
    else call?.reject(new RangeError(data.error));
  };
  const counters = new Float64Array(status);
  return {
    node,
    latency: plan.outputLatencyFrames,
    close: closer(node, status),
    get position() {
      return counters[0];
    },
    meters: () => {
      const out = {};
      let k = 0;
      for (const [id, n] of layout) {
        out[id] = Array.from(peaks.subarray(k, k + n));
        k += n;
      }
      peaks.fill(0);
      return out;
    },
    enqueue: (events) => new Promise((resolve, reject) => {
      const message = { id: next++, events: baked(events) };
      waiting.set(message.id, { resolve, reject });
      node.port.postMessage(message);
    })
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
