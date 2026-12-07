// Native test for the s2 probe's pure decision, sample-math, and reporting layers.
//
// The probe itself cannot run anywhere but Windows, so verdict.h and report.h are
// kept Windows-header-free (aside from verdict.h's self-contained _WIN32 HRESULT
// pull-in) and verified natively on macOS/Linux as well as cross-compiled for Windows.
//
// Build and run (macOS / Linux):
//   clang++ -std=c++17 -Wall -Wextra -Werror verdict_test.cc -o /tmp/verdict_test && /tmp/verdict_test
//   /tmp/verdict_test --dump-sample-jsonl | python3 -c 'import json, sys; [json.loads(line) for line in sys.stdin]'
//
// Build (MinGW Windows cross-compile):
//   x86_64-w64-mingw32-g++ -std=c++17 -Wall -Wextra -Werror verdict_test.cc -o /tmp/verdict_test.exe

#include "verdict.h"
#include "report.h"

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <string>
#include <string_view>
#include <vector>

namespace {

int g_checks = 0;

void checkImpl(bool cond, const char* file, int line, const char* expr) {
    ++g_checks;
    if (!cond) {
        std::fprintf(stderr, "FAIL %s:%d  %s\n", file, line, expr);
        std::abort();
    }
}

#define CHECK(cond) checkImpl((cond), __FILE__, __LINE__, #cond)

// A pass that got all the way through with audible samples. Each case below starts
// from this and breaks exactly one thing, so the table reads as "what goes wrong".
CaptureResult healthy() {
    CaptureResult r;
    r.activated       = true;
    r.initialized     = true;
    r.ladderComplete  = true;
    r.captured        = true;
    r.captureError    = S_OK;
    r.framesSeen      = 48000;
    r.framesExpected  = 48000;
    r.peakAbs         = 1000;
    r.discontinuities = 0;
    return r;
}

void expect(const char* what, const CaptureResult& r, PassOutcome want) {
    const PassOutcome got = classify(r);
    ++g_checks;
    if (got != want) {
        std::fprintf(stderr, "FAIL %-48s expected %s, got %s\n",
                     what, passOutcomeName(want), passOutcomeName(got));
        std::abort();
    }
    std::printf("  %-48s %s\n", what, passOutcomeName(got));
}

size_t outcomeIndex(PassOutcome o) {
    switch (o) {
        case PassOutcome::ActivationFailed: return 0u;
        case PassOutcome::InitializeFailed: return 1u;
        case PassOutcome::SetupFailed:      return 2u;
        case PassOutcome::CaptureError:     return 3u;
        case PassOutcome::NoData:           return 4u;
        case PassOutcome::Truncated:        return 5u;
        case PassOutcome::CorruptSamples:   return 6u;
        case PassOutcome::Discontinuous:    return 7u;
        case PassOutcome::Silent:           return 8u;
        case PassOutcome::Audio:            return 9u;
    }
    std::abort();
}

size_t verdictIndex(PairVerdict v) {
    switch (v) {
        case PairVerdict::NoVerdictInclude:           return 0u;
        case PairVerdict::NoVerdictExclude:           return 1u;
        case PairVerdict::WorksConditional:           return 2u;
        case PairVerdict::Risk2Suspected:             return 3u;
        case PairVerdict::AmbiguousBothSilent:        return 4u;
        case PairVerdict::NotNarrowingOrContaminated: return 5u;
    }
    std::abort();
}

void testEveryOutcomeIsReachableAndDistinct() {
    std::printf("classify() — one case per outcome:\n");

    bool seen[10] = {};
    auto record = [&](const char* what, const CaptureResult& r, PassOutcome want) {
        expect(what, r, want);
        seen[outcomeIndex(want)] = true;
    };

    CaptureResult r = healthy(); r.activated = false;
    record("never activated", r, PassOutcome::ActivationFailed);

    // The mid-ladder case. This was misreported as InitializeFailed — "every format
    // was rejected" — on the strength of however many rungs ran before it.
    r = healthy(); r.initialized = false; r.ladderComplete = false;
    record("activation failed PART WAY THROUGH the ladder", r, PassOutcome::ActivationFailed);

    r = healthy(); r.initialized = false; r.ladderComplete = true;
    record("ladder exhausted, no format accepted", r, PassOutcome::InitializeFailed);

    // SetEventHandle / GetService / Start. Once reported as "the stream started and
    // not one packet arrived" — false, and it buried the responsible HRESULT.
    r = healthy(); r.captured = false; r.framesSeen = 0;
    record("capture setup failed, stream never ran", r, PassOutcome::SetupFailed);

    r = healthy(); r.captureError = static_cast<HRESULT>(0x88890004u);
    record("read failed part way through", r, PassOutcome::CaptureError);

    // Once classified Silent, which against an audible control printed RISK 2.
    r = healthy(); r.framesSeen = 0; r.peakAbs = 0;
    record("started, delivered no packet", r, PassOutcome::NoData);

    // Event starvation after data: one packet arrived, then the stream went quiet
    // for the rest of the interval. framesSeen > 0 made this CONCLUSIVE before.
    r = healthy(); r.framesSeen = 1000;
    record("delivered a sliver, then stopped signalling", r, PassOutcome::Truncated);

    // Boundary check: exact 50% coverage is NOT truncated.
    r = healthy(); r.framesSeen = 24000; r.framesExpected = 48000; r.peakAbs = 0;
    record("exact 50pct coverage, silent", r, PassOutcome::Silent);

    // Float32 pass with only non-finite (NaN/Inf) non-zero data: peakAbs == 0,
    // nonFiniteSamples > 0 -> CorruptSamples (even if discontinuities also occurred).
    r = healthy(); r.peakAbs = 0; r.nonFiniteSamples = 12;
    record("non-finite float32 samples with zero peakAbs", r, PassOutcome::CorruptSamples);

    r = healthy(); r.peakAbs = 0; r.nonFiniteSamples = 4; r.discontinuities = 2;
    record("non-finite samples take precedence over disc", r, PassOutcome::CorruptSamples);

    r = healthy(); r.peakAbs = 0; r.discontinuities = 3;
    record("frames LOST and the remainder silent", r, PassOutcome::Discontinuous);

    r = healthy(); r.peakAbs = 0;
    record("clean capture, every sample zero", r, PassOutcome::Silent);

    // THE PROBE'S PRINCIPAL VERDICT DEPENDS ON THIS ONE. Start() is a stream state
    // transition, so the first packet may legitimately carry DATA_DISCONTINUITY on
    // every single run.
    r = healthy(); r.peakAbs = 0; r.firstPacketDiscontinuity = true;
    record("startup marker only, remainder silent", r, PassOutcome::Silent);

    // ...and it must not rescue a pass that lost frames LATER, either.
    r = healthy(); r.peakAbs = 0; r.firstPacketDiscontinuity = true; r.discontinuities = 1;
    record("startup marker AND a real mid-capture gap", r, PassOutcome::Discontinuous);

    r = healthy();
    record("clean capture with audible samples", r, PassOutcome::Audio);

    // Audio surviving partial NaNs: finite signal > 0 still classifies Audio
    // while preserving nonFiniteSamples.
    r = healthy(); r.nonFiniteSamples = 7;
    record("audible capture with partial NaN samples", r, PassOutcome::Audio);
    CHECK(r.nonFiniteSamples == 7u);

    for (size_t i = 0; i < 10u; ++i) {
        CHECK(seen[i]);
    }
}

// Hearing the target is conclusive; not hearing it is not. A dropout or partial NaNs
// must never turn a genuine positive into a re-run.
void testAudioSurvivesADropoutAndPartialNans() {
    CaptureResult r = healthy();
    r.discontinuities = 99;
    CHECK(classify(r) == PassOutcome::Audio);
    CHECK(conclusive(classify(r)));

    CaptureResult partialNan = healthy();
    partialNan.peakAbs = 1;
    partialNan.peakFloat = 1e-5f;
    partialNan.nonFiniteSamples = 5;
    CHECK(classify(partialNan) == PassOutcome::Audio);
    CHECK(conclusive(classify(partialNan)));
    CHECK(partialNan.nonFiniteSamples == 5u);
}

void testNonConclusiveOutcomesAreAllRefused() {
    const PassOutcome refused[] = {
        PassOutcome::ActivationFailed, PassOutcome::InitializeFailed,
        PassOutcome::SetupFailed,      PassOutcome::CaptureError,
        PassOutcome::NoData,           PassOutcome::Truncated,
        PassOutcome::CorruptSamples,   PassOutcome::Discontinuous
    };
    for (const PassOutcome o : refused) {
        CHECK(!conclusive(o));
    }
    CHECK(conclusive(PassOutcome::Silent));
    CHECK(conclusive(PassOutcome::Audio));
}

// THE INVARIANT THE WHOLE DESIGN RESTS ON. Swept exhaustively across all
// 2^10 = 1024 boolean combinations including nonFiniteSamples: if conclusive() ever
// admits a pass that did not genuinely run to completion, the include/exclude
// comparison can blame the process tree for a capture that produced nothing.
void testConclusiveImpliesThePassActuallyCompleted() {
    int totalStates = 0;
    int conclusiveSeen = 0;
    for (int activated = 0; activated < 2; ++activated)
    for (int initialized = 0; initialized < 2; ++initialized)
    for (int ladder = 0; ladder < 2; ++ladder)
    for (int captured = 0; captured < 2; ++captured)
    for (int err = 0; err < 2; ++err)
    for (int frames = 0; frames < 2; ++frames)
    for (int peak = 0; peak < 2; ++peak)
    for (int nonFinite = 0; nonFinite < 2; ++nonFinite)
    for (int disc = 0; disc < 2; ++disc)
    for (int cover = 0; cover < 2; ++cover) {
        ++totalStates;
        CaptureResult r;
        r.activated                = activated != 0;
        r.initialized              = initialized != 0;
        r.ladderComplete           = ladder != 0;
        r.captured                 = captured != 0;
        r.captureError             = err ? static_cast<HRESULT>(0x88890004u) : S_OK;
        r.framesSeen               = frames ? 4800u : 0u;
        r.peakAbs                  = peak ? 500 : 0;
        r.nonFiniteSamples         = nonFinite ? 3u : 0u;
        r.discontinuities          = disc ? 2u : 0u;
        r.firstPacketDiscontinuity = true;
        r.framesExpected           = cover ? 48000u : 4800u;

        const PassOutcome o = classify(r);

        // firstPacketDiscontinuity must never alter classification across all 1024 states.
        CaptureResult twin = r;
        twin.firstPacketDiscontinuity = false;
        CHECK(classify(twin) == o);

        if (!conclusive(o)) {
            continue;
        }
        ++conclusiveSeen;

        // Only Silent and Audio may be conclusive...
        CHECK(o == PassOutcome::Silent || o == PassOutcome::Audio);
        // ...and reaching either REQUIRES every stage to have succeeded.
        CHECK(r.activated);
        CHECK(r.initialized);
        CHECK(r.captured);
        CHECK(!FAILED(r.captureError));
        CHECK(r.framesSeen > 0u);
        // ...including that it covered a plausible share of the requested interval.
        CHECK(r.framesExpected == 0u || r.framesSeen * 2u >= r.framesExpected);
        // Silent specifically must hide neither lost frames nor non-finite samples.
        if (o == PassOutcome::Silent) {
            CHECK(r.discontinuities == 0u && r.nonFiniteSamples == 0u);
        }
    }
    CHECK(totalStates == 1024);
    CHECK(conclusiveSeen > 0);
    std::printf("\nexhaustive sweep: %d states, %d conclusive, all genuinely complete\n",
                totalStates, conclusiveSeen);
}

void testFloatToPcm16() {
    const float pinf = std::numeric_limits<float>::infinity();
    const float ninf = -std::numeric_limits<float>::infinity();
    const float qnan = std::numeric_limits<float>::quiet_NaN();

    CHECK(floatToPcm16(0.0f) == 0);
    CHECK(floatToPcm16(-0.0f) == 0);
    CHECK(floatToPcm16(1.0f) == 32767);
    CHECK(floatToPcm16(-1.0f) == -32767);
    CHECK(floatToPcm16(1.5f) == 32767);
    CHECK(floatToPcm16(-2.0f) == -32767);
    CHECK(floatToPcm16(0.5f) == 16384);
    CHECK(floatToPcm16(-0.5f) == -16384);
    CHECK(floatToPcm16(1e-5f) == 0);
    CHECK(floatToPcm16(1e-40f) == 0);
    CHECK(floatToPcm16(pinf) == 0);
    CHECK(floatToPcm16(ninf) == 0);
    CHECK(floatToPcm16(qnan) == 0);
}

void testAccumulateFloat32Samples() {
    const float pinf = std::numeric_limits<float>::infinity();
    const float ninf = -std::numeric_limits<float>::infinity();
    const float qnan = std::numeric_limits<float>::quiet_NaN();

    // 1. All zeros (+0.0f and -0.0f)
    {
        const float in[] = {0.0f, -0.0f, 0.0f, -0.0f};
        int16_t pcm[4] = {99, 99, 99, 99};
        size_t used = 0;
        CaptureResult res = healthy();
        res.peakAbs = 0;
        res.peakFloat = 0.0f;
        res.nonFiniteSamples = 0;

        accumulateFloat32Samples(in, 4, pcm, 4, &used, &res);
        CHECK(used == 4u);
        CHECK(res.peakFloat == 0.0f);
        CHECK(res.peakAbs == 0);
        CHECK(res.nonFiniteSamples == 0u);
        for (size_t i = 0; i < 4u; ++i) {
            CHECK(pcm[i] == 0);
        }
        CHECK(classify(res) == PassOutcome::Silent);
    }

    // 2. Quiet finite non-zero (1e-5f, 1e-38f, -1e-5f): PCM16 quantizes to 0,
    //    yet peakFloat > 0 and peakAbs >= 1 so classify() returns Audio.
    {
        const float in[] = {1e-38f, -1e-5f, 1e-5f};
        int16_t pcm[3] = {42, 42, 42};
        size_t used = 0;
        CaptureResult res = healthy();
        res.peakAbs = 0;
        res.peakFloat = 0.0f;
        res.nonFiniteSamples = 0;

        accumulateFloat32Samples(in, 3, pcm, 3, &used, &res);
        CHECK(used == 3u);
        CHECK(res.peakFloat == 1e-5f);
        CHECK(res.peakAbs >= 1);
        CHECK(res.nonFiniteSamples == 0u);
        CHECK(pcm[0] == 0 && pcm[1] == 0 && pcm[2] == 0);
        CHECK(classify(res) == PassOutcome::Audio);
    }

    // 3. Over-unity (1.25f, -1.5f): peakFloat stays unclipped at 1.5f,
    //    peakAbs == 32767, PCM16 clamps to +/-32767.
    {
        const float in[] = {1.25f, -1.5f};
        int16_t pcm[2] = {};
        size_t used = 0;
        CaptureResult res = healthy();
        res.peakAbs = 0;
        res.peakFloat = 0.0f;
        res.nonFiniteSamples = 0;

        accumulateFloat32Samples(in, 2, pcm, 2, &used, &res);
        CHECK(used == 2u);
        CHECK(res.peakFloat == 1.5f);
        CHECK(res.peakAbs == 32767);
        CHECK(res.nonFiniteSamples == 0u);
        CHECK(pcm[0] == 32767);
        CHECK(pcm[1] == -32767);
    }

    // 4. Mixed NaN / +/-Inf with zeros and valid samples
    {
        const float in[] = {0.0f, qnan, pinf, ninf, 0.25f, -0.5f, qnan};
        int16_t pcm[7] = {7, 7, 7, 7, 7, 7, 7};
        size_t used = 0;
        CaptureResult res = healthy();
        res.peakAbs = 0;
        res.peakFloat = 0.0f;
        res.nonFiniteSamples = 0;

        accumulateFloat32Samples(in, 7, pcm, 7, &used, &res);
        CHECK(used == 7u);
        CHECK(res.nonFiniteSamples == 4u);
        CHECK(std::isfinite(res.peakFloat));
        CHECK(res.peakFloat == 0.5f);
        CHECK(res.peakAbs == 16384);
        CHECK(pcm[0] == 0);
        CHECK(pcm[1] == 0);
        CHECK(pcm[2] == 0);
        CHECK(pcm[3] == 0);
        CHECK(pcm[4] == 8192);
        CHECK(pcm[5] == -16384);
        CHECK(pcm[6] == 0);
        CHECK(classify(res) == PassOutcome::Audio);
    }

    // 5. All non-finite -> CorruptSamples (non-conclusive)
    {
        const float in[] = {qnan, pinf, ninf};
        int16_t pcm[3] = {5, 5, 5};
        size_t used = 0;
        CaptureResult res = healthy();
        res.peakAbs = 0;
        res.peakFloat = 0.0f;
        res.nonFiniteSamples = 0;

        accumulateFloat32Samples(in, 3, pcm, 3, &used, &res);
        CHECK(used == 3u);
        CHECK(res.nonFiniteSamples == 3u);
        CHECK(res.peakFloat == 0.0f);
        CHECK(res.peakAbs == 0);
        CHECK(pcm[0] == 0 && pcm[1] == 0 && pcm[2] == 0);
        CHECK(classify(res) == PassOutcome::CorruptSamples);
        CHECK(!conclusive(classify(res)));
    }

    // 6. Buffer capacity cap (pcmCapSamples < count): metrics still scan all samples
    {
        const float in[] = {0.0f, 0.25f, qnan, -0.75f, pinf, 1.25f};
        int16_t pcm[6] = {111, 111, 222, 222, 222, 222};
        size_t used = 0;
        CaptureResult res = healthy();
        res.peakAbs = 0;
        res.peakFloat = 0.0f;
        res.nonFiniteSamples = 0;

        accumulateFloat32Samples(in, 6, pcm, 2, &used, &res);
        CHECK(used == 2u);
        CHECK(pcm[0] == 0);
        CHECK(pcm[1] == 8192);
        CHECK(pcm[2] == 222);
        CHECK(pcm[3] == 222);
        CHECK(pcm[4] == 222);
        CHECK(pcm[5] == 222);
        CHECK(res.nonFiniteSamples == 2u);
        CHECK(res.peakFloat == 1.25f);
        CHECK(res.peakAbs == 32767);
    }

    // 7. Null pointer guards
    {
        CaptureResult res;
        int16_t pcm[2] = {1, 2};
        size_t used = 0;
        accumulateFloat32Samples(nullptr, 2, pcm, 2, &used, &res);
        CHECK(used == 0u);
        CHECK(res.nonFiniteSamples == 0u);

        const float in[] = {0.5f};
        accumulateFloat32Samples(in, 1, pcm, 2, &used, nullptr);
        CHECK(used == 0u);
    }
}

void testIsRtFormatCompatible() {
    auto makeFmt = [](bool init, uint32_t rate, uint16_t ch, SampleFormat fmt) {
        CaptureResult r;
        r.initialized = init;
        r.rate = rate;
        r.channels = ch;
        r.sampleFormat = fmt;
        return r;
    };

    CHECK(isRtFormatCompatible(makeFmt(true, 48000u, 1u, SampleFormat::Float32)));
    CHECK(isRtFormatCompatible(makeFmt(true, 48000u, 2u, SampleFormat::Float32)));
    CHECK(isRtFormatCompatible(makeFmt(true, 48000u, 1u, SampleFormat::Float32Extensible)));
    CHECK(isRtFormatCompatible(makeFmt(true, 48000u, 2u, SampleFormat::Float32Extensible)));

    CHECK(!isRtFormatCompatible(makeFmt(true, 48000u, 2u, SampleFormat::Pcm16)));
    CHECK(!isRtFormatCompatible(makeFmt(true, 48000u, 2u, SampleFormat::Unknown)));
    CHECK(!isRtFormatCompatible(makeFmt(true, 44100u, 2u, SampleFormat::Float32)));
    CHECK(!isRtFormatCompatible(makeFmt(true, 48000u, 0u, SampleFormat::Float32)));
    CHECK(!isRtFormatCompatible(makeFmt(true, 48000u, 3u, SampleFormat::Float32)));
    CHECK(!isRtFormatCompatible(makeFmt(false, 48000u, 2u, SampleFormat::Float32)));
    CHECK(!isRtFormatCompatible(makeFmt(false, 48000u, 1u, SampleFormat::Float32Extensible)));
}

void testClassifyPairExhaustive() {
    const PassOutcome allOutcomes[10] = {
        PassOutcome::ActivationFailed,
        PassOutcome::InitializeFailed,
        PassOutcome::SetupFailed,
        PassOutcome::CaptureError,
        PassOutcome::NoData,
        PassOutcome::Truncated,
        PassOutcome::CorruptSamples,
        PassOutcome::Discontinuous,
        PassOutcome::Silent,
        PassOutcome::Audio
    };

    bool seenVerdict[6] = {};
    int pairsChecked = 0;

    for (const PassOutcome inc : allOutcomes) {
        for (const PassOutcome exc : allOutcomes) {
            ++pairsChecked;
            const PairVerdict got = classifyPair(inc, exc);
            seenVerdict[verdictIndex(got)] = true;

            PairVerdict want = PairVerdict::NotNarrowingOrContaminated;
            if (!conclusive(inc)) {
                want = PairVerdict::NoVerdictInclude;
            } else if (!conclusive(exc)) {
                want = PairVerdict::NoVerdictExclude;
            } else if (inc == PassOutcome::Audio && exc == PassOutcome::Silent) {
                want = PairVerdict::WorksConditional;
            } else if (inc == PassOutcome::Silent && exc == PassOutcome::Audio) {
                want = PairVerdict::Risk2Suspected;
            } else if (inc == PassOutcome::Silent && exc == PassOutcome::Silent) {
                want = PairVerdict::AmbiguousBothSilent;
            } else {
                want = PairVerdict::NotNarrowingOrContaminated;
            }

            CHECK(got == want);

            if (!conclusive(inc) || !conclusive(exc)) {
                CHECK(got == PairVerdict::NoVerdictInclude ||
                      got == PairVerdict::NoVerdictExclude);
            }
        }
    }

    CHECK(pairsChecked == 100);
    for (size_t i = 0; i < 6u; ++i) {
        CHECK(seenVerdict[i]);
    }
}

void testReportEscapingAndHex() {
    // jsonEscape: quotes, backslash, control chars, NUL via string_view, UTF-8 passthrough
    CHECK(jsonEscape("") == "");
    CHECK(jsonEscape("plain ascii 123") == "plain ascii 123");
    CHECK(jsonEscape("\"\\") == "\\\"\\\\");
    CHECK(jsonEscape("\b\f\n\r\t") == "\\b\\f\\n\\r\\t");

    const char withNulBytes[] = {'a', '\0', 'b'};
    CHECK(jsonEscape(std::string_view(withNulBytes, 3)) == "a\\u0000b");

    const char ctrlBytes[] = {'\x01', '\x1f', ' '};
    CHECK(jsonEscape(std::string_view(ctrlBytes, 3)) == "\\u0001\\u001f ");

    // Multi-byte UTF-8 passthrough (2-byte, 3-byte, 4-byte sequences)
    const std::string utf8 = "caf\xC3\xA9 \xE2\x80\x94 \xF0\x9F\x8E\xB5";
    CHECK(jsonEscape(utf8) == utf8);

    // mdEscapeCell: |, \, backticks, \r, \n
    CHECK(mdEscapeCell("a|b\\c`d\r\ne") == "a\\|b\\\\c\\`d  e");
    CHECK(mdEscapeCell("clean cell") == "clean cell");

    // formatHrHex: negative HRESULT must format as exact 10-char 32-bit hex
    const std::string audclntErr = formatHrHex(static_cast<HRESULT>(0x88890004u));
    CHECK(audclntErr.size() == 10u);
    CHECK(audclntErr == "0x88890004");
    CHECK(formatHrHex(S_OK) == "0x00000000");
    CHECK(formatHrHex(static_cast<HRESULT>(0x80070005u)) == "0x80070005");
}

struct SampleReportBundle {
    SessionMeta meta;
    AppRunRecord run;
    SlotSkippedRecord skipped;
    std::string endedUtc;
};

SampleReportBundle makeSampleReportBundle() {
    SampleReportBundle b;
    b.meta.schemaVersion = 1;
    b.meta.osMajor = 10;
    b.meta.osMinor = 0;
    b.meta.osBuild = 22631;
    b.meta.arch = "x64";
    b.meta.mode = "matrix";
    b.meta.startedUtc = "2026-12-06T23:50:00Z";
    b.meta.defaultSeconds = 8;
    b.meta.bundleName = "s2-22631-20261206-235000";

    b.run.slot = "chrome";
    b.run.runIndex = 1;
    b.run.timestampUtc = "2026-12-06T23:50:20Z";
    b.run.hwnd = 0x00000000000A1B2Cull;
    b.run.pid = 4242;
    b.run.image = "chrome.exe";
    b.run.imageAccessDenied = false;
    b.run.processTreeTruncated = false;
    b.run.seconds = 8;

    DescendantProc d1;
    d1.pid = 4243;
    d1.parentPid = 4242;
    d1.depth = 1;
    d1.image = "chrome.exe";
    DescendantProc d2;
    d2.pid = 4299;
    d2.parentPid = 4243;
    d2.depth = 2;
    d2.image = "audio_helper.exe";
    b.run.descendants.push_back(d1);
    b.run.descendants.push_back(d2);

    // Include pass: Float32Extensible accepted, audio captured, synthetic NaN peakFloat
    b.run.inc.activated = true;
    b.run.inc.initialized = true;
    b.run.inc.ladderComplete = true;
    b.run.inc.captured = true;
    b.run.inc.captureError = S_OK;
    b.run.inc.sampleFormat = SampleFormat::Float32Extensible;
    b.run.inc.rate = 48000;
    b.run.inc.channels = 2;
    b.run.inc.bits = 32;
    b.run.inc.acceptedBufHns = 0;
    b.run.inc.acceptedPerHns = 0;
    b.run.inc.framesSeen = 384000;
    b.run.inc.framesExpected = 384000;
    b.run.inc.framesSilentFlag = 0;
    b.run.inc.discontinuities = 0;
    b.run.inc.firstPacketDiscontinuity = true;
    b.run.inc.wavWritten = true;
    b.run.inc.staleWavPresent = false;
    b.run.inc.peakAbs = 18000;
    b.run.inc.peakFloat = std::numeric_limits<float>::quiet_NaN();
    b.run.inc.nonFiniteSamples = 2;
    b.run.inc.lastHr = S_OK;
    b.run.incLastHrName = "S_OK";
    b.run.incCaptureErrorName = "S_OK";
    b.run.incWavRelPath = "wavs/chrome_run1_inc.wav";

    LadderAttempt a1;
    a1.format = SampleFormat::Float32Extensible;
    a1.rate = 48000;
    a1.channels = 2;
    a1.bits = 32;
    a1.bufHns = 0;
    a1.perHns = 0;
    a1.hr = S_OK;
    a1.hrName = "S_OK";
    a1.succeeded = true;
    b.run.incLadder.push_back(a1);

    // Exclude pass: failed init with AUDCLNT_E_UNSUPPORTED_FORMAT + ladder attempts
    b.run.exc.activated = true;
    b.run.exc.initialized = false;
    b.run.exc.ladderComplete = true;
    b.run.exc.captured = false;
    b.run.exc.lastHr = static_cast<HRESULT>(0x88890008u);
    b.run.exc.peakFloat = std::numeric_limits<float>::infinity();
    b.run.excLastHrName = "AUDCLNT_E_UNSUPPORTED_FORMAT";
    b.run.excCaptureErrorName = "S_OK";
    b.run.excWavRelPath = "wavs/should_not_appear.wav";

    LadderAttempt e1;
    e1.format = SampleFormat::Float32Extensible;
    e1.rate = 48000;
    e1.channels = 2;
    e1.bits = 32;
    e1.bufHns = 0;
    e1.perHns = 0;
    e1.hr = static_cast<HRESULT>(0x88890008u);
    e1.hrName = "AUDCLNT_E_UNSUPPORTED_FORMAT";
    e1.succeeded = false;
    b.run.excLadder.push_back(e1);

    b.run.incOutcome = classify(b.run.inc);
    b.run.excOutcome = classify(b.run.exc);
    b.run.pairVerdict = classifyPair(b.run.incOutcome, b.run.excOutcome);

    b.run.operatorCheck.targetStillPlayingInExclude = "yes";
    b.run.operatorCheck.targetAudibleDuringRun = "yes";
    b.run.operatorCheck.excludeWavHeardTarget = "skipped";
    b.run.operatorCheck.notes = "line1 \"quoted\" \\ back\\slash\nline2\t|pipe`tick\x01";

    b.skipped.slot = "spotify";
    b.skipped.timestampUtc = "2026-12-06T23:51:00Z";
    b.skipped.reason = "not installed on test host\n\"quoted\"";

    b.endedUtc = "2026-12-06T23:52:00Z";
    return b;
}

void assertSingleLineNoWindowTitle(const std::string& s) {
    CHECK(s.find('\n') == std::string::npos);
    CHECK(s.find('\r') == std::string::npos);
    CHECK(s.find("\"windowTitle\"") == std::string::npos);
    CHECK(s.find("windowTitle") == std::string::npos);
}

void testReportJsonlRecords() {
    const SampleReportBundle b = makeSampleReportBundle();

    // Session start: >= 20348 -> belowDocumentedFloor:false
    const std::string l1 = formatSessionStartJsonl(b.meta);
    assertSingleLineNoWindowTitle(l1);
    CHECK(l1.find("\"type\":\"session_start\"") != std::string::npos);
    CHECK(l1.find("\"schemaVersion\":1") != std::string::npos);
    CHECK(l1.find("\"belowDocumentedFloor\":false") != std::string::npos);

    // Session start: 19045 -> belowDocumentedFloor:true; 0 -> false
    SessionMeta win10Meta = b.meta;
    win10Meta.osBuild = 19045;
    const std::string l1Win10 = formatSessionStartJsonl(win10Meta);
    assertSingleLineNoWindowTitle(l1Win10);
    CHECK(l1Win10.find("\"belowDocumentedFloor\":true") != std::string::npos);

    SessionMeta unknownMeta = b.meta;
    unknownMeta.osBuild = 0;
    CHECK(formatSessionStartJsonl(unknownMeta).find("\"belowDocumentedFloor\":false") != std::string::npos);

    // App run: NaN/Inf sanitized to finite JSON, failed init acceptedFormat:null,
    // descendants, ladder, escaped notes, no windowTitle
    const std::string l2 = formatAppRunJsonl(b.run);
    assertSingleLineNoWindowTitle(l2);
    CHECK(l2.find("\"type\":\"app_run\"") != std::string::npos);
    CHECK(l2.find("\"peakFloat\":0") != std::string::npos);
    CHECK(l2.find("nan") == std::string::npos);
    CHECK(l2.find("NaN") == std::string::npos);
    CHECK(l2.find("inf") == std::string::npos);
    CHECK(l2.find("Inf") == std::string::npos);
    CHECK(l2.find("\"acceptedFormat\":null") != std::string::npos);
    CHECK(l2.find("\"compatibleWithRt\":true") != std::string::npos);
    CHECK(l2.find("\"wavPath\":\"wavs/chrome_run1_inc.wav\"") != std::string::npos);
    CHECK(l2.find("should_not_appear.wav") == std::string::npos);
    CHECK(l2.find("\"image\":\"audio_helper.exe\"") != std::string::npos);
    CHECK(l2.find("\"hr\":\"0x88890008\"") != std::string::npos);
    CHECK(l2.find("\"notes\":\"line1 \\\"quoted\\\" \\\\ back\\\\slash\\nline2\\t|pipe`tick\\u0001\"") != std::string::npos);

    // Negative infinity peakFloat also sanitizes cleanly
    AppRunRecord negInfRun = b.run;
    negInfRun.inc.peakFloat = -std::numeric_limits<float>::infinity();
    const std::string l2NegInf = formatAppRunJsonl(negInfRun);
    assertSingleLineNoWindowTitle(l2NegInf);
    CHECK(l2NegInf.find("inf") == std::string::npos);
    CHECK(l2NegInf.find("Inf") == std::string::npos);

    // Slot skipped
    const std::string l3 = formatSlotSkippedJsonl(b.skipped);
    assertSingleLineNoWindowTitle(l3);
    CHECK(l3.find("\"type\":\"slot_skipped\"") != std::string::npos);
    CHECK(l3.find("\"slot\":\"spotify\"") != std::string::npos);
    CHECK(l3.find("not installed on test host\\n\\\"quoted\\\"") != std::string::npos);

    // Session end
    const std::string l4 = formatSessionEndJsonl(b.meta, 1u, 1u, b.endedUtc);
    assertSingleLineNoWindowTitle(l4);
    CHECK(l4.find("\"type\":\"session_end\"") != std::string::npos);
    CHECK(l4.find("\"measuredRuns\":1,\"skippedSlots\":1") != std::string::npos);
}

AppRunRecord makeSimpleRun(const std::string& slot,
                           uint32_t runIndex,
                           bool rtCompatible,
                           PassOutcome incOutcome,
                           PassOutcome excOutcome,
                           const std::string& notes) {
    AppRunRecord r;
    r.slot = slot;
    r.runIndex = runIndex;
    r.timestampUtc = "2026-12-06T23:55:00Z";
    r.hwnd = 0x1234ull;
    r.pid = 1000u + runIndex;
    r.image = slot + ".exe";
    r.inc.activated = true;
    r.inc.initialized = true;
    r.inc.ladderComplete = true;
    r.inc.captured = true;
    r.inc.rate = 48000;
    r.inc.channels = 2;
    r.inc.bits = rtCompatible ? 32 : 16;
    r.inc.sampleFormat = rtCompatible ? SampleFormat::Float32 : SampleFormat::Pcm16;
    r.inc.acceptedBufHns = 200000;
    r.inc.acceptedPerHns = 0;
    r.inc.framesSeen = 384000;
    r.inc.framesExpected = 384000;
    r.exc = r.inc;
    r.incOutcome = incOutcome;
    r.excOutcome = excOutcome;
    r.pairVerdict = classifyPair(incOutcome, excOutcome);
    r.operatorCheck.notes = notes;
    return r;
}

void testReportSummaryMarkdown() {
    SessionMeta meta;
    meta.osMajor = 10;
    meta.osMinor = 0;
    meta.arch = "x64";
    meta.startedUtc = "2026-12-06T23:50:00Z";
    meta.bundleName = "s2-test-bundle";

    // 1. Risk 3 state: osBuild = 19045 conclusive
    {
        meta.osBuild = 19045;
        std::vector<AppRunRecord> runs;
        runs.push_back(makeSimpleRun("chrome", 1, true, PassOutcome::Audio, PassOutcome::Silent, "conclusive win10"));
        const std::string md = formatSummaryMarkdown(meta, runs, {});
        CHECK(md.find("Build `19045` (< 20348) achieved at least one conclusive capture pass") != std::string::npos);
        CHECK(md.find("UNMEASURED") == std::string::npos);
        CHECK(md.find("**YES**") != std::string::npos);
        CHECK(md.find("| yes |") != std::string::npos);
        CHECK(md.find("## Prior Attempts (Retried Slots)") == std::string::npos);
        CHECK(md.find("windowTitle") == std::string::npos);
    }

    // 2. Risk 3 state: osBuild = 19045 non-conclusive (plus PCM16 fallback -> RT NO)
    {
        meta.osBuild = 19045;
        std::vector<AppRunRecord> runs;
        runs.push_back(makeSimpleRun("chrome", 1, false, PassOutcome::ActivationFailed, PassOutcome::ActivationFailed, "failed"));
        const std::string md = formatSummaryMarkdown(meta, runs, {});
        CHECK(md.find("Build `19045` (< 20348) produced **no conclusive pass**") != std::string::npos);
        CHECK(md.find("**NO** (PCM16 fallback taken") != std::string::npos);
        CHECK(md.find("| no |") != std::string::npos);
    }

    // 3. Risk 3 state: osBuild = 22631 explicitly noting Windows 10 22H2 is UNMEASURED
    //    + retry history + skipped slot rendering + MD cell escaping
    {
        meta.osBuild = 22631;
        std::vector<AppRunRecord> runs;
        runs.push_back(makeSimpleRun("chrome", 1, true, PassOutcome::NoData, PassOutcome::NoData, "first|attempt`1\nretry"));
        runs.push_back(makeSimpleRun("chrome", 2, true, PassOutcome::Audio, PassOutcome::Silent, "second|attempt\\ok"));

        std::vector<SlotSkippedRecord> skips;
        SlotSkippedRecord sk1;
        sk1.slot = "spotify";
        sk1.reason = "not running|skipped";
        SlotSkippedRecord sk2;
        sk2.slot = "chrome";
        sk2.reason = "should be hidden because chrome later ran";
        skips.push_back(sk1);
        skips.push_back(sk2);

        const std::string md = formatSummaryMarkdown(meta, runs, skips);
        CHECK(md.find("Measured machine is build `22631` (>= 20348). **Windows 10 22H2 (19045) is UNMEASURED**") != std::string::npos);
        CHECK(md.find("| chrome | chrome.exe (1002) | 2 | Audio | Silent |") != std::string::npos);
        CHECK(md.find("second\\|attempt\\\\ok") != std::string::npos);
        CHECK(md.find("| spotify | — | 0 | skipped | skipped | — | — | — | — | not running\\|skipped |") != std::string::npos);
        CHECK(md.find("should be hidden because chrome later ran") == std::string::npos);
        CHECK(md.find("## Prior Attempts (Retried Slots)") != std::string::npos);
        CHECK(md.find("| chrome | 1 | chrome.exe (1001) | NoData | NoData | NoVerdictInclude | first\\|attempt\\`1 retry |") != std::string::npos);
    }

    // 4. osBuild == 0 unsettled fallback
    {
        meta.osBuild = 0;
        const std::string md = formatSummaryMarkdown(meta, {}, {});
        CHECK(md.find("OS build could not be read (`RtlGetVersion` returned 0). Risk 3 unsettled.") != std::string::npos);
        CHECK(md.find("None (no pass succeeded `IAudioClient::Initialize`).") != std::string::npos);
    }
}

int dumpSampleJsonl() {
    const SampleReportBundle b = makeSampleReportBundle();
    std::printf("%s\n", formatSessionStartJsonl(b.meta).c_str());
    std::printf("%s\n", formatAppRunJsonl(b.run).c_str());
    std::printf("%s\n", formatSlotSkippedJsonl(b.skipped).c_str());
    std::printf("%s\n", formatSessionEndJsonl(b.meta, 1u, 1u, b.endedUtc).c_str());
    return 0;
}

}  // namespace

int main(int argc, char** argv) {
    if (argc >= 2 && std::strcmp(argv[1], "--dump-sample-jsonl") == 0) {
        return dumpSampleJsonl();
    }

    testEveryOutcomeIsReachableAndDistinct();
    testAudioSurvivesADropoutAndPartialNans();
    testNonConclusiveOutcomesAreAllRefused();
    testConclusiveImpliesThePassActuallyCompleted();
    testFloatToPcm16();
    testAccumulateFloat32Samples();
    testIsRtFormatCompatible();
    testClassifyPairExhaustive();
    testReportEscapingAndHex();
    testReportJsonlRecords();
    testReportSummaryMarkdown();

    std::printf("\nverdict_test: %d checks passed\n", g_checks);
    return 0;
}
