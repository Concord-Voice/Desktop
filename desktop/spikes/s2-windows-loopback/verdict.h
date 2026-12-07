// concord s2 probe — the PURE decision and sample-math layer, split out so it can be EXECUTED.
//
// Everything here is a function of CaptureResult and raw sample buffers alone: no COM,
// no WASAPI, no Windows API beyond the HRESULT type. That is the whole reason it lives
// in its own header — s2probe.cpp cannot run anywhere but Windows, and this is the half
// where every verdict and float32->PCM16 conversion is actually decided.
//
// Included by s2probe.cpp and report.h, so there is one definition and it is the shipped one.

#ifndef CONCORD_S2_VERDICT_H_
#define CONCORD_S2_VERDICT_H_

#include <cmath>
#include <cstddef>
#include <cstdint>

// SELF-CONTAINED ON BOTH PLATFORMS: under _WIN32 pull <windows.h> directly so
// verdict_test.cc compiles standalone on Windows without /FIwindows.h.
#if defined(_WIN32)
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
#  include <windows.h>
#else
// Native-test shim. int32_t (NOT long): Windows `long` is 32 bits, so 0x88890004
// is negative and FAILED() is true; on 64-bit Unix `long` is 64 bits and positive.
typedef int32_t HRESULT;
#  define S_OK ((HRESULT)0L)
#  define FAILED(hr) (((HRESULT)(hr)) < 0)
#endif

enum class SampleFormat : uint8_t {
    Unknown = 0,
    Pcm16,
    Float32,
    Float32Extensible
};

struct CaptureResult {
    bool         activated                = false;
    bool         initialized              = false;
    bool         captured                 = false;
    // A read that failed PART WAY THROUGH. Held separately from lastHr, which by
    // then holds Start()'s success.
    HRESULT      captureError             = S_OK;
    SampleFormat sampleFormat             = SampleFormat::Unknown;
    uint32_t     rate                     = 0;
    uint16_t     channels                 = 0;
    uint16_t     bits                     = 0;
    // Accepted Initialize() buffer/periodicity in 100-ns units (-1 when uninitialized;
    // 0 is a valid accepted shared-mode event-driven duration).
    int64_t      acceptedBufHns           = -1;
    int64_t      acceptedPerHns           = -1;
    uint64_t     framesSeen               = 0;
    uint64_t     framesSilentFlag         = 0;   // packets marked AUDCLNT_BUFFERFLAGS_SILENT
    // Mid-stream DATA_DISCONTINUITY packet count (excludes the very first packet after Start()).
    uint64_t     discontinuities          = 0;
    bool         firstPacketDiscontinuity = false;
    // Frames implied by rate x seconds.
    uint64_t     framesExpected           = 0;
    // True only when THIS pass wrote a complete WAV file cleanly.
    bool         wavWritten               = false;
    // True when a previous run's WAV at the same path could not be deleted before capture
    // and this pass did not overwrite it cleanly.
    bool         staleWavPresent          = false;
    // True only if every rung of the format ladder was actually tried.
    bool         ladderComplete           = false;
    int32_t      peakAbs                  = 0;     // max |sample| on 0..32767 scale (min 1 for finite non-zero float)
    float        peakFloat                = 0.0f;  // max finite |sample| for float32 passes (unclipped)
    uint64_t     nonFiniteSamples         = 0;     // count of NaN / +/-Inf samples in float32 passes
    HRESULT      lastHr                   = S_OK;
};

// What a single pass actually ESTABLISHED. Both console summaries and report.h read this
// rather than re-deriving pass verdicts independently.
enum class PassOutcome : uint8_t {
    ActivationFailed,   // no process-loopback client could be opened
    InitializeFailed,   // activated, EVERY ladder rung tried, none accepted
    SetupFailed,        // Initialize took, but SetEventHandle/GetService/Start did not
    CaptureError,       // stream started, then a read failed part way through
    NoData,             // stream started and not one packet ever arrived
    Truncated,          // delivered SOME audio, then stopped signalling for the rest
    CorruptSamples,     // float32 pass yielded only non-finite (NaN/Inf) non-zero data
    Discontinuous,      // frames were LOST, and what did arrive was silent
    Silent,             // captured cleanly, start to finish; every sample finite zero
    Audio               // finite non-zero samples present
};

enum class PairVerdict : uint8_t {
    NoVerdictInclude,
    NoVerdictExclude,
    WorksConditional,
    Risk2Suspected,
    AmbiguousBothSilent,
    NotNarrowingOrContaminated
};

static inline PassOutcome classify(const CaptureResult& r) {
    if (!r.activated)             return PassOutcome::ActivationFailed;
    if (!r.initialized)           return r.ladderComplete ? PassOutcome::InitializeFailed
                                                          : PassOutcome::ActivationFailed;
    if (!r.captured)              return PassOutcome::SetupFailed;
    if (FAILED(r.captureError))   return PassOutcome::CaptureError;
    if (r.framesSeen == 0u)       return PassOutcome::NoData;
    if (r.framesExpected > 0u && r.framesSeen * 2u < r.framesExpected) {
        return PassOutcome::Truncated;
    }
    if (r.peakAbs > 0)            return PassOutcome::Audio;
    if (r.nonFiniteSamples > 0u)  return PassOutcome::CorruptSamples;
    if (r.discontinuities > 0u)   return PassOutcome::Discontinuous;
    return PassOutcome::Silent;
}

// True only when the pass ran to completion and its silence (or audio) means what
// it appears to mean. CorruptSamples and all other failure modes are refused.
static inline bool conclusive(PassOutcome o) {
    return o == PassOutcome::Silent || o == PassOutcome::Audio;
}

static inline PairVerdict classifyPair(PassOutcome inc, PassOutcome exc) {
    if (!conclusive(inc)) return PairVerdict::NoVerdictInclude;
    if (!conclusive(exc)) return PairVerdict::NoVerdictExclude;
    if (inc == PassOutcome::Audio && exc == PassOutcome::Silent) {
        return PairVerdict::WorksConditional;
    }
    if (inc == PassOutcome::Silent && exc == PassOutcome::Audio) {
        return PairVerdict::Risk2Suspected;
    }
    if (inc == PassOutcome::Silent && exc == PassOutcome::Silent) {
        return PairVerdict::AmbiguousBothSilent;
    }
    return PairVerdict::NotNarrowingOrContaminated;
}

// Convert a single float32 sample to 16-bit signed PCM for universal WAV playback.
// Non-finite samples (NaN, +/-Inf) map safely to 0; finite samples clamp to [-1.0, 1.0]
// and round to [-32767, 32767] with zero undefined behavior across all IEEE-754 patterns.
static inline int16_t floatToPcm16(float sample) {
    if (!std::isfinite(sample)) return 0;
    float clamped = sample;
    if (clamped > 1.0f)  clamped = 1.0f;
    if (clamped < -1.0f) clamped = -1.0f;
    long rounded = std::lround(static_cast<double>(clamped) * 32767.0);
    if (rounded > 32767L)  rounded = 32767L;
    if (rounded < -32767L) rounded = -32767L;
    return static_cast<int16_t>(rounded);
}

// Scan raw float32 samples BEFORE quantization to update peakFloat, peakAbs, and
// nonFiniteSamples, while writing converted 16-bit PCM samples into pcmOut up to
// pcmCapSamples. Any finite non-zero sample guarantees peakAbs >= 1 so quiet float
// audio never rounds to 0 and impersonates Silent.
static inline void accumulateFloat32Samples(const float* samples,
                                            size_t count,
                                            int16_t* pcmOut,
                                            size_t pcmCapSamples,
                                            size_t* pcmUsedSamples,
                                            CaptureResult* res) {
    if (samples == nullptr || res == nullptr) return;
    for (size_t i = 0; i < count; ++i) {
        const float s = samples[i];
        int16_t converted = 0;
        if (!std::isfinite(s)) {
            res->nonFiniteSamples += 1u;
            converted = 0;
        } else {
            const float a = std::fabs(s);
            if (a > res->peakFloat) {
                res->peakFloat = a;
            }
            if (a > 0.0f) {
                const float clamped = a > 1.0f ? 1.0f : a;
                long scaled = std::lround(static_cast<double>(clamped) * 32767.0);
                if (scaled < 1L)     scaled = 1L;
                if (scaled > 32767L) scaled = 32767L;
                if (static_cast<int32_t>(scaled) > res->peakAbs) {
                    res->peakAbs = static_cast<int32_t>(scaled);
                }
            }
            converted = floatToPcm16(s);
        }
        if (pcmOut != nullptr && pcmUsedSamples != nullptr && *pcmUsedSamples < pcmCapSamples) {
            pcmOut[*pcmUsedSamples] = converted;
            *pcmUsedSamples += 1u;
        }
    }
}

// Mirrors concord::audiocap::rt::acceptsSourceFormat() in desktop/native/concord-audiocap/rt/capture_backend.h:
// 48 kHz, mono or stereo, 32-bit IEEE float.
static inline bool isRtFormatCompatible(const CaptureResult& r) {
    return r.initialized
        && r.rate == 48000u
        && (r.channels == 1u || r.channels == 2u)
        && (r.sampleFormat == SampleFormat::Float32 || r.sampleFormat == SampleFormat::Float32Extensible);
}

#endif  // CONCORD_S2_VERDICT_H_
