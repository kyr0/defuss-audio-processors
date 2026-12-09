/** Package root: the runtime every processor shares (engine, rings, control, graph bridges). Each processor is its own
 * entry point, so an app loads and fetches only the Wasm modules it imports. VERIFIED: pkgroll emits one dist file per
 * processor, each holding only its own Wasm URL. */

export { Engine, type Recording } from './engine.ts';
export { graphInput, graphOutput, install, type Bridge, type Live, type LiveOptions } from './live.ts';
export { createEngine, load, render, type RenderOptions } from './offline.ts';
export { fromTurn, modulated, toTurn, type ParamRange, type Scale } from './modulation.ts';
export { defineProcessor, type Processor } from './processor.ts';
export { audioRings, Control, controlRing, RECORD, RingReader } from './rings.ts';
/** The ringbuf.js class this package's rings use; producers and consumers of the rings may use it from any thread. */
export { RingBuffer } from 'ringbuf.js';
export { paramId, ramp, RESET, type ParamEvent, type ParamSpec, type ProcessorSpec, type ResetEvent } from './spec.ts';
