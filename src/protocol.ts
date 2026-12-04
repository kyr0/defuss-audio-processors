/** processorOptions of the three worklet processors; live.ts builds them and worklet.ts reads them. VERIFIED: `make lint`
 * typechecks both sides against these types. */

export const DSP = 'dap-processor';
export const GRAPH_INPUT = 'dap-graph-input';
export const GRAPH_OUTPUT = 'dap-graph-output';

export interface DspOptions {
  module: WebAssembly.Module;
  channels: number;
  capacity: number;
  /** [param id, value] pairs applied before the first sample. */
  params: [number, number][];
  input: SharedArrayBuffer[];
  output: SharedArrayBuffer[];
  control: SharedArrayBuffer;
  status: SharedArrayBuffer;
}

export interface GraphInputOptions {
  rings: SharedArrayBuffer[];
  status: SharedArrayBuffer;
}

export interface GraphOutputOptions {
  rings: SharedArrayBuffer[];
  /** Frames that must be queued before playback starts or resumes after an underrun. */
  prefill: number;
  status: SharedArrayBuffer;
}
