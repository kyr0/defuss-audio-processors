/** A cache for expensive analysis (plans/01-existing-processors-20261210-bfd26955.md A8: "cache expensive analysis via
 * sample hash with settings and analysis version"): a result is stored under the recording's hash (assetHash), the
 * analysis's name and version and its settings, so a changed recording, a changed setting or a new version of the
 * analysis runs it again. The store is the host's (a Map, IndexedDB, a file).
 * VERIFIED: tests/analysis-control.test.ts. */
import type { Recording } from './engine.ts';
import { assetHash } from './rack-file.ts';

export interface AnalysisStore {
  get(key: string): unknown;
  set(key: string, value: unknown): unknown;
}

/** The key of a result: name, version, the recording's hash and the settings by sorted name. */
export async function analysisKey(recording: Recording, analysis: { name: string; version: number; settings?: Readonly<Record<string, unknown>> }): Promise<string> {
  const settings = Object.keys(analysis.settings ?? {}).sort().map((k) => [k, analysis.settings![k]]);
  return `${analysis.name}@${analysis.version}:${await assetHash(recording)}:${JSON.stringify(settings)}`;
}

/** The stored result for `recording` and `analysis`, or `run`'s, then stored. */
export async function cachedAnalysis<T>(store: AnalysisStore, recording: Recording, analysis: { name: string; version: number; settings?: Readonly<Record<string, unknown>> }, run: () => Promise<T>): Promise<T> {
  const key = await analysisKey(recording, analysis), hit = await store.get(key);
  if (hit !== undefined) return hit as T;
  const result = await run();
  await store.set(key, result);
  return result;
}
