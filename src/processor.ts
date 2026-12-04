/** Binds a spec to its offline and live entry points. Closures instead of class methods let callers destructure
 * `render` and `live` from a processor. VERIFIED: e2e/consumer/check.ts imports a destructured `render` and
 * typechecks. */

import { live, type Live, type LiveOptions } from './live.ts';
import { load, render, type RenderOptions } from './offline.ts';
import type { ProcessorSpec } from './spec.ts';

/** What every processor entry point exports: its spec, offline rendering and live (AudioWorklet) mode. */
export interface Processor {
  readonly spec: ProcessorSpec;
  /** Compiles (once) and returns the processor's Wasm module. */
  load(): Promise<WebAssembly.Module>;
  /** Renders input to output arrays through a fresh instance; works in browsers, Node and Bun. */
  render(options: RenderOptions): Promise<Float32Array[]>;
  /** Runs the processor on the audio thread of `context`, between ringbuf.js rings. */
  live(context: BaseAudioContext, options?: LiveOptions): Promise<Live>;
}

export function defineProcessor(spec: ProcessorSpec): Processor {
  return {
    spec,
    load: () => load(spec),
    render: (options) => render(spec, options),
    live: (context, options) => live(spec, context, options),
  };
}
