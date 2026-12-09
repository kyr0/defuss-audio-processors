/** @jsxImportSource defuss */
/** The Basic Pitch tool's view: no controls of its own (moved from site/catalog.ts on 2026-12-09). Its host is site/tool-card.ts, which runs the tool and writes
 * the readouts. VERIFIED: e2e/docs.ts runs its card. */
import { noteActivations } from '../../analysis/basic_pitch.ts';

export const tool = noteActivations;
