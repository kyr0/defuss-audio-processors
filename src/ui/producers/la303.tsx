/** @jsxImportSource defuss */
/** The defuss LA-303's view: this package's controls for its parameters, every one a whole number (config.ts WHOLE).
 * The instrument boots the package's open controller firmware.
 * VERIFIED: e2e/docs.ts plays its card and, for the LA-303, a patch the demo phrase plays. */
import { la303 } from '../../producers/la303.ts';

export const processor = la303;
