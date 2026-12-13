import { parameterId } from "./kernel.js";
import { ControlWriter, RUN, SIGNAL, UNDERRUNS, sharedRings } from "./rings.js";
const probe = Uint8Array.of(
  0,
  97,
  115,
  109,
  1,
  0,
  0,
  0,
  1,
  5,
  1,
  96,
  0,
  1,
  123,
  3,
  2,
  1,
  0,
  10,
  22,
  1,
  20,
  0,
  253,
  12,
  ...new Uint8Array(16),
  11
);
const supportsSimd = () => WebAssembly.validate(probe);
function wasmURL(backend = "auto") {
  const variant = backend === "auto" ? supportsSimd() ? "simd" : "scalar" : backend;
  return variant === "simd" ? new URL("../wasm/reverb-simd.wasm", import.meta.url) : new URL("../wasm/reverb-scalar.wasm", import.meta.url);
}
const modules = /* @__PURE__ */ new Map();
function loadGraphModule(backend = "auto") {
  const url = wasmURL(backend);
  let compiled = modules.get(url.href);
  if (!compiled) {
    compiled = (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error("Reverb WASM HTTP " + res.status);
      return WebAssembly.compile(await res.arrayBuffer());
    })();
    modules.set(url.href, compiled);
    compiled.catch(() => modules.delete(url.href));
  }
  return compiled;
}
const defaultBufferFrames = 1024;
const canThread = () => typeof SharedArrayBuffer === "function" && globalThis.crossOriginIsolated === true;
const installations = /* @__PURE__ */ new WeakMap();
async function createReverbNode(ctx, opts = {}) {
  const url = String(opts.workletURL ?? new URL("./worklet.js", import.meta.url));
  let byUrl = installations.get(ctx);
  if (!byUrl) installations.set(ctx, byUrl = /* @__PURE__ */ new Map());
  let installation = byUrl.get(url);
  if (!installation) {
    installation = ctx.audioWorklet.addModule(url);
    byUrl.set(url, installation);
    installation.catch(() => byUrl.delete(url));
  }
  const [module] = await Promise.all([opts.module ?? loadGraphModule(opts.backend), installation]);
  for (const [k, v] of Object.entries(opts.params ?? {})) parameterId(k, v);
  const events = (opts.events ?? []).map((e) => {
    if (!Number.isSafeInteger(e.frame) || e.frame < 0)
      throw new RangeError("Expected absolute sample frame");
    return "reset" in e ? { id: -1, value: 0, frame: e.frame } : { id: parameterId(e.param, e.value), value: e.value, frame: e.frame };
  }).sort((a, b) => a.frame - b.frame);
  const offline = typeof OfflineAudioContext === "function" && ctx instanceof OfflineAudioContext;
  const shared = (opts.bufferFrames ?? defaultBufferFrames) > 0 && canThread() && !offline ? sharedRings(opts.bufferFrames ?? defaultBufferFrames) : void 0;
  const layout = {
    numberOfInputs: 2,
    numberOfOutputs: 3,
    outputChannelCount: [2, 2, 2],
    channelCount: 2,
    channelCountMode: "max",
    channelInterpretation: "discrete"
  };
  const node = shared ? new AudioWorkletNode(ctx, "defuss-reverb-ring-v1", { ...layout, processorOptions: { shared } }) : new AudioWorkletNode(ctx, "defuss-reverb-v1", {
    ...layout,
    processorOptions: { module, params: opts.params ?? {}, events }
  });
  const control = shared && new ControlWriter(shared), state = shared && new Int32Array(shared.state);
  let closed = false;
  const report = (error) => {
    if (opts.onError) opts.onError(error);
    else node.dispatchEvent(new ErrorEvent("error", { message: error.message, error }));
  };
  let acknowledge, fail;
  const ready = new Promise((resolve, reject) => {
    acknowledge = resolve;
    fail = reject;
  });
  ready.catch(() => {
  });
  node.onprocessorerror = () => {
    const e = new Error("Reverb worklet stopped");
    fail(e);
    report(e);
  };
  const failure = (message) => {
    const error = new Error(message);
    fail(error);
    report(error);
  };
  let pending = shared ? 2 : 1;
  const started = () => --pending === 0 && acknowledge();
  node.port.onmessage = (e) => {
    if (e.data.ready) started();
    else if (e.data.error) failure(e.data.error);
  };
  const worker = shared && new Worker(opts.workerURL ?? new URL("./render-worker.js", import.meta.url));
  if (worker) {
    worker.onmessage = (e) => {
      if (e.data.ready) started();
      else if (e.data.error) failure(e.data.error);
    };
    worker.onerror = (e) => failure(e.message || "Reverb render worker failed to start");
    worker.postMessage({ module, sampleRate: ctx.sampleRate, params: opts.params ?? {}, events, shared });
  }
  const post = (id, value, frame) => {
    if (closed) throw new Error("Reverb node is closed");
    if (frame !== void 0 && (!Number.isSafeInteger(frame) || frame < 0))
      throw new RangeError("Expected absolute sample frame");
    if (!control) node.port.postMessage({ id, value, frame });
    else if (!control.push(frame ?? -1, id, value)) failure("Automation queue full");
  };
  const bufferFrames = shared?.bufferFrames ?? 0;
  return {
    node,
    ready,
    /** Render-ahead frames in use; 0 on the direct path. */
    bufferFrames,
    /** Seconds the threaded path delays every output bus. */
    latency: bufferFrames / ctx.sampleRate,
    /** Render quanta played as silence because the worker was late (always 0 on the direct path). */
    underruns: () => state ? Atomics.load(state, UNDERRUNS) : 0,
    set: (name, value, frame) => post(parameterId(name, value), value, frame),
    reset: (frame) => post(-1, 0, frame),
    close() {
      if (closed) return;
      closed = true;
      fail(new Error("Reverb node closed"));
      if (state) {
        Atomics.store(state, RUN, 0);
        Atomics.notify(state, SIGNAL);
      }
      node.port.postMessage({ close: true });
      worker?.terminate();
      node.disconnect();
      node.port.close();
    }
  };
}
export {
  canThread,
  createReverbNode,
  defaultBufferFrames,
  loadGraphModule,
  supportsSimd,
  wasmURL
};
