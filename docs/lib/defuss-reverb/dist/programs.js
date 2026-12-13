import { presets } from "./bank.js";
function getPreset(key) {
  const p = typeof key === "number" ? presets[key] : presets.find((p2) => p2.id === key || p2.name === key);
  if (!p) throw new RangeError("Unknown reverb preset " + key);
  return { ...p.params };
}
export {
  getPreset
};
