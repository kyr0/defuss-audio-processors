import { presets } from "./bank.js";
function midiEvent(bytes, frame, options = {}) {
  if (!Number.isFinite(frame)) throw new RangeError("MIDI frame must be finite");
  const status = bytes[0], a = bytes[1], b = bytes[2], op = status >> 4;
  if (status < 128 || status >= 240 || options.channel !== void 0 && options.channel !== (status & 15) + 1)
    return null;
  if (!Number.isInteger(a) || a < 0 || a > 127) return null;
  const event = (param, value) => ({
    frame: Math.max(0, Math.round(frame)),
    param,
    value
  });
  if (op === 12) return a < presets.length ? event("preset", a) : null;
  if (!Number.isInteger(b) || b < 0 || b > 127) return null;
  if ((op === 9 || op === 8) && a === 60) return event("freeze", op === 9 && b > 0 ? 1 : 0);
  if (op !== 11) return null;
  const t = b / 127;
  switch (a) {
    case 1:
      return event("modDepth", 2 * t);
    case 64:
      return event("freeze", b >= 64 ? 1 : 0);
    case 71:
      return event("decay", 0.1 * 300 ** t);
    case 74:
      return event("brightness", 18 * t - 9);
    case 91:
      return event("wet", t);
    case 120:
    case 123:
      return event("freeze", 0);
    default:
      return null;
  }
}
function timed(messages, sampleRate, units, options) {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new RangeError("Invalid MIDI sample rate");
  return messages.flatMap((m) => {
    const e = midiEvent(m.data, m.time * sampleRate / units, options);
    return e ? [e] : [];
  }).sort((a, b) => a.frame - b.frame);
}
const recorderEvents = (messages, sampleRate, options) => timed(messages, sampleRate, 1, options);
const transformerEvents = (messages, sampleRate, options) => timed(messages, sampleRate, 1e3, options);
function sendMidi(target, data, frame, options) {
  const e = midiEvent(data, frame, options);
  return e ? target.set(e.param, e.value, e.frame) !== false : false;
}
function bindMidiInput(input, target, ctx, originFrame = () => 0, options) {
  const listener = (e) => {
    if (!e.data) return;
    const ts = ctx.getOutputTimestamp?.();
    const now = ts?.contextTime !== void 0 && ts.performanceTime && ts.contextTime > 0 ? ts.contextTime + (e.timeStamp - ts.performanceTime) / 1e3 : ctx.currentTime + (e.timeStamp - performance.now()) / 1e3;
    sendMidi(target, e.data, Math.max(0, Math.round(ctx.sampleRate * now) - originFrame()), options);
  };
  input.addEventListener("midimessage", listener);
  return () => input.removeEventListener("midimessage", listener);
}
export {
  bindMidiInput,
  midiEvent,
  recorderEvents,
  sendMidi,
  transformerEvents
};
