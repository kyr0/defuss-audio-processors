/** @jsxImportSource defuss */
/** The LM-1's view: this package's controls for its multisound, envelope, filter, tuning, pan, bend and damper; its note
 * parameters stay off the rack (config.ts HIDDEN), since its MIDI map writes them. Its collection is the host's
 * (PatchHost.sample, the docs site's ten multisounds of Libre Studio), as a sample source's recording is.
 * VERIFIED: e2e/docs.ts plays its card on the demo phrase and in the patch editor. */
import { lm1 } from '../../producers/lm1.ts';

export const processor = lm1;
