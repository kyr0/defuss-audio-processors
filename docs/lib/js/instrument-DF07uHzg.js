import { a as audioRings, d as RingBuffer, C as Control, c as controlRing, s as statusBuffer } from './rings-Bwm4_Iyk.js';
import { g as graphInput } from './live-BORy8PKv.js';
import { m as modulated, M as MOD_STEP } from './offline-VXfuVNh3.js';
import { p as paramId, R as RESET } from './spec-Bbndk8nJ.js';

const isInstrument = (p) => "needs" in p;
const takesMidi = (live) => "receive" in live;
const CABLE_MS = 10;
class InstrumentControl extends Control {
  constructor(spec, initial, clock, send) {
    super(spec, controlRing(1), statusBuffer(), initial);
    this.clock = clock;
    this.send = send;
  }
  clock;
  send;
  get position() {
    return this.clock.frames;
  }
  get busy() {
    return 0;
  }
  push(frame, code, value) {
    this.send(code, value, frame);
    return true;
  }
}
const PANIC = [Uint8Array.of(176, 123, 0), Uint8Array.of(176, 120, 0)];
function instrument(name, facade) {
  const spec = {
    name,
    inputs: 0,
    outputs: 2,
    params: facade.spec.params.map(({ name: n, default: d, min, max, unit, values }) => ({ name: n, default: d, min, max, ...unit ? { unit } : {}, ...values ? { values } : {} }))
  };
  const firmwareOf = (self2, options) => {
    const image = options.firmware ?? self2.firmware;
    if (!image && facade.spec.firmware === "required") throw new Error(`${name}: needs your firmware image (${facade.spec.label} boots none of its own)`);
    return image ? { firmware: image } : {};
  };
  const self = {
    spec,
    label: facade.spec.label,
    needs: facade.spec.firmware,
    firmware: void 0,
    load: () => Promise.reject(new Error(`${name} runs in ${facade.spec.label}'s own engine: it has no Wasm module`)),
    async render(options) {
      if (options.input?.length) throw new RangeError(`${name}: a generator takes no input`);
      const { sampleRate } = options, frames = options.frames ?? 0, params = options.params ?? {};
      for (const [k, v] of Object.entries(params)) paramId(spec, k, v);
      const events = [...options.events ?? []];
      for (const [param, m] of Object.entries(options.modulation ?? {})) {
        const p = spec.params[paramId(spec, param, 0)], range = m.range ?? { min: p.min, max: p.max, scale: { kind: "linear" } };
        const sets = events.filter((e) => !e.reset && e.param === param).sort((a, b) => a.frame - b.frame);
        const length = frames + Math.round((options.tail ?? 0) * sampleRate);
        let base = params[param] ?? p.default, next = 0, sent = m.event ? base >= 0.5 ? 1 : 0 : Math.round(base);
        for (let at = 0; at < length; at += MOD_STEP) {
          while (next < sets.length && sets[next].frame <= at) base = sets[next++].value;
          const v = modulated(range, base, m.signal[Math.min(at + MOD_STEP, m.signal.length) - 1] ?? 0);
          const value = m.event ? v >= 0.5 ? 1 : 0 : Math.round(v);
          if (value === sent) continue;
          sent = value;
          events.push({ frame: at, param, value });
        }
      }
      events.sort((a, b) => a.frame - b.frame);
      return facade.render({
        sampleRate,
        frames,
        params,
        ...firmwareOf(self, options),
        ...options.tail === void 0 ? {} : { tail: options.tail },
        events: events.map((e) => e.reset ? { frame: e.frame, reset: true } : { frame: e.frame, param: e.param, value: e.value }),
        ...options.midi ? { midi: options.midi } : {}
      });
    },
    async live(context, options = {}) {
      if (!("getOutputTimestamp" in context)) throw new Error(`${name}: plays live on an AudioContext only (render() works offline)`);
      const params = options.params ?? {};
      for (const [k, v] of Object.entries(params)) paramId(spec, k, v);
      if (options.input?.length) throw new RangeError(`${name}: a generator takes no input`);
      const output = options.output ?? audioRings(2, options.frames);
      if (output.length !== 2) throw new RangeError(`${name}: needs 0 input and 2 output ring(s)`);
      const bridge = await graphInput(context, { rings: output });
      let played;
      try {
        played = await facade.live(context, { params, ...firmwareOf(self, options) });
      } catch (e) {
        bridge.close();
        throw e;
      }
      played.node.connect(bridge.node);
      const ctx = context, rate = ctx.sampleRate;
      const timeOf = (frame) => {
        const first = bridge.first;
        if (frame < 0 || first === null) return 0;
        const at = (first + frame) / rate, stamp = ctx.getOutputTimestamp();
        return stamp.performanceTime && stamp.contextTime !== void 0 ? stamp.performanceTime + (at - stamp.contextTime) * 1e3 : performance.now() + (at - ctx.currentTime) * 1e3;
      };
      const cables = /* @__PURE__ */ new Map(), scratch = new Float32Array(4096);
      const control = new InstrumentControl(spec, params, bridge, (code, value, frame) => {
        if (code === RESET) for (const bytes of PANIC) played.receive(bytes, timeOf(frame));
        else if (!cables.has(spec.params[code].name)) played.set(spec.params[code].name, value, timeOf(frame));
      });
      const timer = setInterval(() => {
        for (const [param, c] of cables) {
          for (let held = c.ring.available_read(); held > 0; ) {
            const n = c.ring.pop(scratch, Math.min(held, scratch.length));
            if (n <= 0) break;
            c.amount = scratch[n - 1];
            held -= n;
          }
          const v = modulated(c.range, control.value(param), c.amount, c.options.depth ?? 0);
          const next = c.options.event ? v >= 0.5 ? 1 : 0 : Math.round(v);
          if (next !== c.sent) played.set(param, c.sent = next);
        }
      }, CABLE_MS);
      let closed = false;
      return {
        node: bridge.node,
        input: [],
        output,
        control,
        get first() {
          return bridge.first;
        },
        receive: (data, time) => played.receive(data, time),
        loadSample: () => Promise.reject(new RangeError(`${name} plays no recording`)),
        modulate(param, ring, range, opts = {}) {
          const p = spec.params[paramId(spec, param, 0)];
          if (!ring) {
            cables.delete(param);
            played.set(param, control.value(param));
            return;
          }
          const base = control.value(param);
          cables.set(param, { ring: new RingBuffer(ring, Float32Array), range: range ?? { min: p.min, max: p.max, scale: { kind: "linear" } }, options: opts, amount: 0, sent: opts.event ? base >= 0.5 ? 1 : 0 : Math.round(base) });
        },
        close() {
          if (closed) return;
          closed = true;
          clearInterval(timer);
          cables.clear();
          played.node.disconnect();
          bridge.close();
          void played.close();
        }
      };
    }
  };
  return self;
}

export { isInstrument as a, instrument as i, takesMidi as t };
