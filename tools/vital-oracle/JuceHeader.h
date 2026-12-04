// Stand-in for JUCE in the oracle build: Vital's synthesis code uses only JUCE's leak-detector macros, apart from
// sample_source.cpp (Base64 and streams in its preset loader), which the Makefile leaves out.
// VERIFIED: 34 of 43 synthesis .cpp files compile with it alone; the rest need the Makefile's -include flags (2026-12-04).
#pragma once
#define JUCE_LEAK_DETECTOR(x)
#define JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(x)
