const clamp01 = (x) => x < 0 ? 0 : x > 1 ? 1 : x;
function toTurn(r, value) {
  const { min, max, scale } = r;
  if (!(max > min)) return 0;
  if (scale.kind === "exponential" && min > 0) return clamp01(Math.log(Math.max(min, value) / min) / Math.log(max / min));
  const linear = clamp01((value - min) / (max - min));
  return scale.kind === "power" ? linear ** (1 / scale.exponent) : linear;
}
function fromTurn(r, turn) {
  const { min, max, scale } = r, t = clamp01(turn);
  if (scale.kind === "exponential" && min > 0) return min * (max / min) ** t;
  return min + (max - min) * (scale.kind === "power" ? t ** scale.exponent : t);
}
const modulated = (r, base, amount) => fromTurn(r, toTurn(r, base) + amount);

export { fromTurn as f, modulated as m, toTurn as t };
