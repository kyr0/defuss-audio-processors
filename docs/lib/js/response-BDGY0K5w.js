function dftAt(x, rate, frequencies) {
  const re = new Float64Array(frequencies.length), im = new Float64Array(frequencies.length);
  for (let k = 0; k < frequencies.length; k++) {
    const w = 2 * Math.PI * frequencies[k] / rate, c = Math.cos(w), s = Math.sin(w);
    let a = 0, b = 0, pr = 1, pi = 0;
    for (let n = 0; n < x.length; n++) {
      a += x[n] * pr;
      b += x[n] * pi;
      const nr = pr * c + pi * s;
      pi = pi * c - pr * s;
      pr = nr;
      if ((n & 1023) === 1023) {
        const m = Math.hypot(pr, pi);
        pr /= m;
        pi /= m;
      }
    }
    re[k] = a;
    im[k] = b;
  }
  return { re, im };
}
async function measureResponse(processor, params, o) {
  const length = o.length ?? 16384, height = o.height ?? 0.1, at = Math.round((o.warm ?? 0.5) * o.sampleRate);
  const channels = processor.spec.inputs ?? 2, into = o.into ?? Array.from({ length: channels }, (_, c) => c);
  const input = Array.from({ length: channels }, () => new Float32Array(at + length));
  for (const c of into) input[c][at] = height;
  const out = await processor.render({ sampleRate: o.sampleRate, input, params: { ...params } });
  const { re, im } = dftAt(out[o.output ?? 0].subarray(at, at + length), o.sampleRate, o.frequencies);
  return {
    gainDb: re.map((r, k) => 10 * Math.log10(Math.max(1e-24, (r * r + im[k] * im[k]) / (height * height)))),
    phase: re.map((r, k) => Math.atan2(im[k], r))
  };
}
function decayTime(ir, sampleRate, band) {
  let x = Float64Array.from(ir);
  if (band) {
    const [lo, hi] = band, f = Math.sqrt(lo * hi), q = f / (hi - lo), w = 2 * Math.PI * f / sampleRate, alpha = Math.sin(w) / (2 * q);
    const a0 = 1 + alpha, b0 = alpha / a0, a1 = -2 * Math.cos(w) / a0, a2 = (1 - alpha) / a0;
    const pass = (y) => {
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < y.length; i++) {
        const v = b0 * y[i] - b0 * x2 - a1 * y1 - a2 * y2;
        x2 = x1;
        x1 = y[i];
        y2 = y1;
        y1 = v;
        y[i] = v;
      }
    };
    pass(x);
    x.reverse();
    pass(x);
    x = x.reverse();
  }
  const energy = new Float64Array(x.length);
  let sum = 0;
  for (let i = x.length - 1; i >= 0; i--) energy[i] = sum += x[i] * x[i];
  if (!(sum > 0)) return NaN;
  const db = (i) => 10 * Math.log10(energy[i] / sum);
  let start = -1, end = -1;
  for (let i = 0; i < x.length; i++) {
    if (start < 0 && db(i) <= -5) start = i;
    if (db(i) <= -35) {
      end = i;
      break;
    }
  }
  if (start < 0 || end <= start) return NaN;
  let sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
  for (let i = start; i <= end; i++) {
    const t = i / sampleRate, y = db(i);
    sx += t;
    sy += y;
    sxx += t * t;
    sxy += t * y;
    n++;
  }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  return slope < 0 ? -60 / slope : NaN;
}
async function harmonics(processor, params, o) {
  const n = 8192, k = Math.max(1, Math.round((o.hz ?? 1e3) * n / o.sampleRate)), hz = k * o.sampleRate / n, count = o.count ?? 5;
  if (!(count >= 2 && count * hz < o.sampleRate / 2)) throw new RangeError(`harmonics: harmonic ${count} of ${hz} Hz lies past Nyquist`);
  const at = Math.round((o.warm ?? 0.1) * o.sampleRate), amplitude = 10 ** ((o.levelDb ?? -6) / 20);
  const sine = Float32Array.from({ length: at + n }, (_, i) => amplitude * Math.sin(2 * Math.PI * hz * i / o.sampleRate));
  const out = await processor.render({ sampleRate: o.sampleRate, input: Array.from({ length: processor.spec.inputs ?? 2 }, () => sine), params: { ...params } });
  const { re, im } = dftAt(out[o.output ?? 0].subarray(at, at + n), o.sampleRate, Array.from({ length: count }, (_, h) => (h + 1) * hz));
  const db = re.map((r, h) => 20 * Math.log10(Math.max(1e-12, 2 * Math.hypot(r, im[h]) / n)));
  return { fundamentalDb: db[0], harmonicsDb: Array.from(db.subarray(1), (v) => v - db[0]) };
}
function stereoLevels(channels, from = 0) {
  const sums = channels.map((x) => x.subarray(from).reduce((e, v) => e + v * v, 0));
  const rmsDb = sums.map((e, c) => 10 * Math.log10(e / Math.max(1, channels[c].length - from)));
  if (channels.length < 2 || !(sums[0] > 0 && sums[1] > 0)) return { rmsDb, correlation: 0 };
  const [l, r] = channels;
  let lr = 0;
  for (let i = from; i < l.length; i++) lr += l[i] * r[i];
  return { rmsDb, correlation: lr / Math.sqrt(sums[0] * sums[1]) };
}

export { dftAt as a, decayTime as d, harmonics as h, measureResponse as m, stereoLevels as s };
