const RESET = -1;
function paramId(spec, name, value) {
  const id = spec.params.findIndex((p) => p.name === name);
  if (id < 0) throw new RangeError(`${spec.name}: unknown parameter "${name}"`);
  if (!Number.isFinite(value)) throw new RangeError(`${spec.name}.${name}: value ${value} is not finite`);
  return id;
}
function ramp(param, from, to, start, frames, step = 32) {
  if (!(frames > 0) || !(step >= 1)) throw new RangeError("ramp: frames and step must be positive");
  const events = [];
  for (let t = 0; t < frames; t += step) events.push({ frame: start + t, param, value: from + (to - from) * t / frames });
  events.push({ frame: start + frames, param, value: to });
  return events;
}

export { RESET as R, paramId as p, ramp as r };
