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

export { dftAt as d, measureResponse as m };
