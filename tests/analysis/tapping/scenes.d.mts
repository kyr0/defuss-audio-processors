// Types of scenes.mjs for the TypeScript tests.
export const rate: number;
export const marks: Record<string, number[]> & { '678902_groups': [number, number][] };
export function wav(id: string): Float32Array;
export function cut(x: Float32Array, from: number, to: number): Float32Array;
export function rng(seed: number): () => number;
export function scaleRms(x: Float32Array, rms: number): Float32Array;
export function grain(x: Float32Array, t: number, bright?: boolean): Float32Array;
export function add(x: Float32Array, y: Float32Array, t: number, gain: number): void;
export function backdrop(room: Float32Array, start: number, duration: number): Float32Array;
export function calibration(room: Float32Array, grains: Float32Array[], seed?: number): Float32Array[];
export function scene(room: Float32Array, grains: Float32Array[], bpm: number, seed: number, pattern?: number[], bars?: number): {
  pcm: Float32Array; times: number[]; steps: (number | null)[]; bpm: number; origin: number;
};
export function match(reference: number[], output: number[], tolerance?: number): { tp: number; fp: number; fn: number; mapped: [number, number][] };
