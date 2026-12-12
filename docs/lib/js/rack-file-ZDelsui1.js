import { c as compileRack } from './rack-BW7UNhVJ.js';

const RACK_FORMAT = "defuss-rack";
const RACK_VERSION = 1;
const RACK_EXTENSION = ".drack";
async function assetHash(r) {
  const frames = r.channels[0]?.length ?? 0, head = new DataView(new ArrayBuffer(16));
  head.setFloat64(0, r.sampleRate, true);
  head.setUint32(8, r.channels.length, true);
  head.setUint32(12, frames, true);
  const bytes = new Uint8Array(16 + 4 * frames * r.channels.length), view = new DataView(bytes.buffer);
  bytes.set(new Uint8Array(head.buffer));
  r.channels.forEach((x, c) => {
    for (let i = 0; i < frames; i++) view.setFloat32(16 + 4 * (c * frames + i), x[i], true);
  });
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}
async function dson() {
  try {
    return (await import('defuss-dson')).DSON;
  } catch {
    throw new Error("rack files need the package defuss-dson (an optional peer): bun add defuss-dson");
  }
}
const obj = (x) => typeof x === "object" && x !== null && !Array.isArray(x);
const fail = (why) => {
  throw new Error(`rack file: ${why}`);
};
function name(n, what) {
  const t = typeof n === "string" ? n.trim() : "";
  return t && t.length <= 80 ? t : fail(`${what} needs a name of 1 to 80 characters`);
}
function checkPresets(presets) {
  if (!obj(presets)) fail("presets is not an object of presets by id");
  const out = {};
  for (const [id, p] of Object.entries(presets)) {
    if (!id || !obj(p) || typeof p.processor !== "string" || !p.processor || !obj(p.params)) fail(`preset ${id} needs a processor and params`);
    const q = p, params = q.params;
    for (const [k, v] of Object.entries(params)) if (typeof v !== "number" || !Number.isFinite(v)) fail(`preset ${id}: ${k} is not a finite number`);
    out[id] = { name: name(q.name, `preset ${id}`), processor: q.processor, params };
  }
  return out;
}
async function checkAssets(assets, hashes) {
  if (!obj(assets)) fail("assets is not an object of recordings by id");
  const out = {};
  for (const [id, a] of Object.entries(assets)) {
    const r = a, channels = r?.channels;
    if (!id || !obj(a) || !(typeof r.sampleRate === "number" && r.sampleRate > 0 && Number.isFinite(r.sampleRate)) || !Array.isArray(channels) || !channels.length || !channels.every((x) => x instanceof Float32Array && x.length === channels[0].length)) fail(`asset ${id} needs a sample rate and channels (Float32Array) of equal length`);
    const asset = { name: name(r.name, `asset ${id}`), sampleRate: r.sampleRate, channels };
    const hash = await assetHash(asset);
    if (hashes === "check" && r.hash !== hash) fail(`asset ${id} does not match its hash: altered or cut short`);
    out[id] = { ...asset, hash };
  }
  return out;
}
function checkRack(rack, presets, assets) {
  if (!obj(rack) || !Array.isArray(rack.nodes) || !Array.isArray(rack.audio)) fail("rack needs nodes and audio cables");
  const r = rack;
  if (r.mod !== void 0 && !Array.isArray(r.mod)) fail("rack: mod is not a list of cables");
  if (r.tempo !== void 0 && !Array.isArray(r.tempo)) fail("rack: tempo is not a list of segments");
  for (const n of r.nodes) {
    if (!obj(n) || typeof n.id !== "string" || typeof n.kind !== "string") fail("a node needs an id and a kind");
    const node = n;
    if (node.sample !== void 0 && !assets[node.sample]) fail(`node ${node.id}: no asset ${String(node.sample)} in the file`);
    if (node.preset === void 0) continue;
    const p = presets[node.preset] ?? fail(`node ${node.id}: no preset ${String(node.preset)} in the file`);
    if (node.kind !== "processor" || node.processor !== p.processor) fail(`node ${node.id}: preset ${String(node.preset)} is for ${p.processor}`);
  }
  return rack;
}
function rackOf(file) {
  const nodes = file.rack.nodes.map((n) => {
    if (n.kind !== "processor" || n.preset === void 0) return n;
    const { preset, ...rest } = n, p = file.presets[preset] ?? fail(`node ${n.id}: no preset ${preset} in the file`);
    return { ...rest, params: { ...p.params, ...n.params } };
  });
  return { ...file.rack, nodes };
}
async function writeRackFile(rackName, rack, options = {}) {
  const presets = checkPresets(options.presets ?? {}), assets = await checkAssets(options.assets ?? {}, "compute");
  const file = { format: RACK_FORMAT, version: RACK_VERSION, name: name(rackName, "a rack"), saved: options.saved ?? /* @__PURE__ */ new Date(), presets, assets, rack: checkRack(rack, presets, assets) };
  return (await dson()).stringify(file);
}
async function readRackFile(text, processors) {
  const DSON = await dson();
  let file;
  try {
    file = DSON.parse(text);
  } catch {
    fail("the text is not DSON");
  }
  if (!obj(file)) fail("not a rack file");
  const f = file;
  if (f.format === "defuss-patch") fail("this is a patch editor file (.dpatch): open it in the patch editor");
  if (f.format !== RACK_FORMAT) fail("not a rack file");
  if (!Number.isInteger(f.version) || f.version < 1) fail("no valid version");
  if (f.version > RACK_VERSION) fail(`version ${f.version} is newer than this version reads (${RACK_VERSION})`);
  const saved = f.saved instanceof Date && !Number.isNaN(f.saved.getTime()) ? f.saved : fail("no save date");
  const presets = checkPresets(f.presets ?? {}), assets = await checkAssets(f.assets ?? {}, "check");
  const out = { format: RACK_FORMAT, version: RACK_VERSION, name: name(f.name, "a rack"), saved, presets, assets, rack: checkRack(f.rack, presets, assets) };
  if (processors) await compileRack(rackOf(out), { sampleRate: 48e3, processors, assets });
  return out;
}

export { RACK_EXTENSION as R, RACK_FORMAT as a, RACK_VERSION as b, assetHash as c, readRackFile as d, rackOf as r, writeRackFile as w };
