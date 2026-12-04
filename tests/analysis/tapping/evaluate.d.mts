// Types of evaluate.mjs for the TypeScript tests.
export type TapRow = [number, number, number, number, number | null, number];
export interface Case { profile: string; taps: TapRow[] }
export interface Evaluation {
  results: Record<string, unknown> & { totals: Record<string, { tp: number; fp: number; fn: number }> };
  performance: { analysedSeconds: number; wallMs: number; speed: number };
  cases: Record<string, Case>;
  profiles: Record<string, Record<string, unknown>>;
  errors: Record<string, string>;
}
export function quantile(values: number[], q: number): number;
export function tapRow(t: { frame: number; reportedFrame: number; velocity: number; snrDb: number; similarity: number | null; lowHighDb: number }): TapRow;
export function lowBand(impl: unknown, pcm: Float32Array, room: unknown): Promise<{ time: number; v: number }[]>;
export function kurtosisTaps(pcm: Float32Array, sampleRate: number): { time: number; v: number }[];
export function evaluate(impl: unknown): Promise<Evaluation>;
export function compositeTakes(ambient: Float32Array): {
  id: string; bright: boolean; label: string; grains: Float32Array[];
  takes: { pcm: Float32Array; times: number[]; steps: (number | null)[]; bpm: number; origin: number }[];
}[];
