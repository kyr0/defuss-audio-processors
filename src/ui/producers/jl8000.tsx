/** @jsxImportSource defuss */
/** The defuss JL8000's view: this package's controls for its parameters, every one a whole number (config.ts WHOLE).
 * The instrument boots the package's free firmware image.
 * VERIFIED: e2e/docs.ts plays its card and, for the LA-303, a patch the demo phrase plays. */
import { jl8000 } from '../../producers/jl8000.ts';

export const processor = jl8000;
