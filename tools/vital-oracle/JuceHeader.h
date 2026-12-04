// Stand-in for JUCE in the oracle build: Vital's synthesis code uses only JUCE's leak-detector macros, apart from
// sample_source.cpp, whose preset loader (Sample::stateToJson, jsonToState) names String, Base64 and
// MemoryOutputStream. The oracle loads samples with Sample::loadSample and never calls the preset loader, so those
// three only have to compile; a call throws instead of returning wrong data.
// VERIFIED: 34 of 43 synthesis .cpp files compile with the macros alone; the rest need the Makefile's -include flags
// (2026-12-04); sample_source.cpp compiles with these stand-ins and records tests/fixtures/producers/sample_source.
#pragma once
#include <cstddef>
#include <stdexcept>
#include <string>

#define JUCE_LEAK_DETECTOR(x)
#define JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(x)

struct String {
  std::string toStdString() const { return text; }
  std::string text;
};

struct MemoryOutputStream {
  explicit MemoryOutputStream(size_t) {}
  const void* getData() const { throw std::logic_error("oracle: JUCE MemoryOutputStream is a stand-in"); }
};

struct Base64 {
  static String toBase64(const void*, size_t) { throw std::logic_error("oracle: JUCE Base64 is a stand-in"); }
  static bool convertFromBase64(MemoryOutputStream&, const std::string&) {
    throw std::logic_error("oracle: JUCE Base64 is a stand-in");
  }
};
