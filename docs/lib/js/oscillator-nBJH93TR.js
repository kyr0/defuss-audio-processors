const OSCILLATOR_PARAMS = [
  { name: "note", default: 69, min: -48, max: 135, unit: "note" },
  { name: "cents", default: 0, min: -100, max: 100, unit: "cents" },
  { name: "level", default: -12, min: -120, max: 0, unit: "dB" },
  { name: "phase", default: 0, min: 0, max: 1 },
  { name: "polarity", default: 0, min: 0, max: 1, values: ["bipolar", "unipolar"] },
  { name: "antialias", default: 1, min: 0, max: 1, values: ["off", "on"] }
];

export { OSCILLATOR_PARAMS as O };
