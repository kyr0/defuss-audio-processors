/* Test-only module for tests/modulators/synth_lfo_simd.test.ts, compiled by tests/cc.ts with -DSIMD_MODULE='"<path>"':
   that processor module, which without -msimd128 takes its scalar path, so the test can compare it with the shipped
   SIMD build. */
#include SIMD_MODULE
