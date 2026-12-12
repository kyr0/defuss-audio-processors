/** @jsxImportSource defuss */
/** The defuss LS-101's view: this package's controls for its parameters, every one a whole number (config.ts WHOLE).
 * The instrument boots the package's open controller firmware.
 * VERIFIED: e2e/docs.ts plays its card and, for the LA-303, a patch the demo phrase plays. */
import { ls101 } from '../../producers/ls101.ts';

export const processor = ls101;
