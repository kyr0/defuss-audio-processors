// src/dap.ts
var param = (name, value, min, max, unit) => ({ name, default: value, min, max, ...unit ? { unit } : {} });
var PARAMS = [
  param("sound", 0, 0, 255),
  param("level", 0.7, 0, 1),
  param("attack", 0, 0, 10, "s"),
  param("decay", 0, 0, 20, "s"),
  param("sustain", 1, 0, 1),
  param("release", 0.3, 0, 10, "s"),
  param("cutoff", 99, 0, 99),
  param("transpose", 0, -24, 24, "st"),
  param("tune", 0, -100, 100, "ct"),
  param("sensitivity", 0.66, 0, 1),
  param("bendRange", 2, 0, 12, "st"),
  param("pan", 0, -1, 1),
  param("key", 60, 0, 127),
  param("noteOn", 0, 0, 127),
  param("noteOff", 0, 0, 1),
  param("bend", 0, -1, 1),
  param("damper", 0, 0, 1),
  param("allOff", 0, 0, 1)
];
function midi(data) {
  const status = data[0] ?? 0, type = status & 240, a = data[1] ?? -1, b = data[2] ?? 0;
  if (!(a >= 0 && a < 128) || !(b >= 0 && b < 128))
    return [];
  if (type === 144 && b > 0)
    return [{ param: "key", value: a }, { param: "noteOn", value: b }];
  if (type === 128 || type === 144)
    return [{ param: "key", value: a }, { param: "noteOff", value: 1 }];
  if (type === 224) {
    const v = a + 128 * b - 8192;
    return [{ param: "bend", value: v / (v < 0 ? 8192 : 8191) }];
  }
  if (type === 192)
    return [{ param: "sound", value: a }];
  if (type === 176) {
    if (a === 7)
      return [{ param: "level", value: b / 127 }];
    if (a === 64)
      return [{ param: "damper", value: b >= 64 ? 1 : 0 }];
    if (a === 120 || a === 123)
      return [{ param: "allOff", value: 1 }];
  }
  return [];
}
var lm1Spec = {
  name: "lm1",
  wasm: new URL("../engines/lm1-dap.wasm", import.meta.url),
  inputs: 0,
  outputs: 2,
  params: PARAMS,
  capacity: { name: "collection", default: 0, max: 7200 },
  midi
};
function lm1Sounds(pack) {
  const rank = (k) => /^\d+$/.test(k) ? [0, Number(k)] : /^drum:\d+$/.test(k) ? [1, Number(k.slice(5))] : [2, 0];
  return Object.keys(pack.meta.sounds).sort((x, y) => {
    const a = rank(x), b = rank(y);
    return a[0] - b[0] || a[1] - b[1] || (x < y ? -1 : x > y ? 1 : 0);
  }).map((key) => ({ key, name: pack.meta.soundNames[key] ?? key }));
}
var MAGIC = 1213;
var HEADER = 8;
var ZONE = 16;
var EXACT = 2 ** 24;
function lm1Recording(pack, sampleRate = 48000) {
  const sounds = lm1Sounds(pack);
  if (!sounds.length || sounds.length > 256)
    throw RangeError("lm1Recording: a collection of 1 to 256 multisounds");
  const zones = sounds.flatMap((s) => pack.meta.sounds[s.key]);
  if (zones.length > 8192)
    throw RangeError("lm1Recording: more than 8192 zones");
  const table = HEADER + 2 * sounds.length + ZONE * zones.length, out = new Float32Array(table + pack.pcm.length);
  out.set([MAGIC, 1, sounds.length, zones.length]);
  let at = HEADER, first = 0;
  for (const s of sounds) {
    const n = pack.meta.sounds[s.key].length;
    out[at++] = first;
    out[at++] = n;
    first += n;
  }
  for (const z of zones) {
    const s = pack.meta.samples[z.sample];
    const row = [
      Math.floor(s.offset / 4096),
      s.offset % 4096,
      s.frames,
      s.channels,
      s.rate,
      z.root,
      z.lo,
      z.hi,
      z.velLo ?? 1,
      z.velHi ?? 127,
      z.start ?? 0,
      z.loopStart ?? 0,
      z.loopEnd ?? 0,
      z.fixed ? 1 : 0,
      z.tune ?? 0,
      z.gain ?? 1
    ];
    if (row.slice(2, 13).some((v) => v >= EXACT))
      throw RangeError("lm1Recording: a sample longer than 2^24 frames");
    out.set(row, at);
    at += ZONE;
  }
  for (let i = 0;i < pack.pcm.length; i++)
    out[table + i] = pack.pcm[i] / 32768;
  return { sampleRate, channels: [out] };
}
function lm1Capacity(recording, sampleRate) {
  const frames = recording.channels[0]?.length ?? 0, rate = Math.fround(sampleRate);
  let seconds = Math.fround(frames / rate);
  if (seconds * rate < frames)
    seconds = Math.fround(seconds * (1 + 2 ** -23));
  return seconds;
}
export {
  lm1Capacity,
  lm1Recording,
  lm1Sounds,
  lm1Spec
};
