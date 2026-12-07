// concord s2 probe — PURE C++17 JSONL and Markdown report serializer.
//
// Zero Windows headers. Compiles and runs natively on macOS, Linux, and Windows so
// escaping, JSON validity, privacy boundaries, and Risk 3 summary logic are tested
// before the binary reaches Windows hardware.
//
// PRIVACY INVARIANT: None of the structs or serializers here store or emit window
// titles, usernames, hostnames, or absolute user-profile paths. Only leaf image
// names (e.g. "chrome.exe"), relative bundle/WAV paths, and numeric/enum telemetry
// are persisted.

#ifndef CONCORD_S2_REPORT_H_
#define CONCORD_S2_REPORT_H_

#include "verdict.h"

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <string>
#include <string_view>
#include <vector>

static inline const char* sampleFormatName(SampleFormat f) {
    switch (f) {
        case SampleFormat::Unknown:           return "unknown";
        case SampleFormat::Pcm16:             return "pcm16";
        case SampleFormat::Float32:           return "float32";
        case SampleFormat::Float32Extensible: return "float32_extensible";
    }
    return "unknown";
}

static inline const char* passOutcomeName(PassOutcome o) {
    switch (o) {
        case PassOutcome::ActivationFailed: return "ActivationFailed";
        case PassOutcome::InitializeFailed: return "InitializeFailed";
        case PassOutcome::SetupFailed:      return "SetupFailed";
        case PassOutcome::CaptureError:     return "CaptureError";
        case PassOutcome::NoData:           return "NoData";
        case PassOutcome::Truncated:        return "Truncated";
        case PassOutcome::CorruptSamples:   return "CorruptSamples";
        case PassOutcome::Discontinuous:    return "Discontinuous";
        case PassOutcome::Silent:           return "Silent";
        case PassOutcome::Audio:            return "Audio";
    }
    return "Unknown";
}

static inline const char* pairVerdictName(PairVerdict v) {
    switch (v) {
        case PairVerdict::NoVerdictInclude:           return "NoVerdictInclude";
        case PairVerdict::NoVerdictExclude:           return "NoVerdictExclude";
        case PairVerdict::WorksConditional:           return "WorksConditional";
        case PairVerdict::Risk2Suspected:             return "Risk2Suspected";
        case PairVerdict::AmbiguousBothSilent:        return "AmbiguousBothSilent";
        case PairVerdict::NotNarrowingOrContaminated: return "NotNarrowingOrContaminated";
    }
    return "Unknown";
}

// RFC 8259 string escaping. Escapes quotes, backslashes, and all control bytes < 0x20.
// Valid UTF-8 sequences >= 0x20 pass through unchanged.
static inline std::string jsonEscape(std::string_view s) {
    std::string out;
    out.reserve(s.size() + 8u);
    for (unsigned char c : s) {
        switch (c) {
            case '"':  out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b";  break;
            case '\f': out += "\\f";  break;
            case '\n': out += "\\n";  break;
            case '\r': out += "\\r";  break;
            case '\t': out += "\\t";  break;
            default:
                if (c < 0x20u) {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned int>(c));
                    out += buf;
                } else {
                    out.push_back(static_cast<char>(c));
                }
                break;
        }
    }
    return out;
}

// Escape Markdown table cell text so pipes, backslashes, backticks, and line breaks
// cannot corrupt the ADR-0043 table layout.
static inline std::string mdEscapeCell(std::string_view s) {
    std::string out;
    out.reserve(s.size());
    for (unsigned char c : s) {
        if (c == '\r' || c == '\n') {
            out.push_back(' ');
        } else if (c == '|' || c == '\\' || c == '`') {
            out.push_back('\\');
            out.push_back(static_cast<char>(c));
        } else {
            out.push_back(static_cast<char>(c));
        }
    }
    return out;
}

static inline std::string formatHrHex(HRESULT hr) {
    char buf[16];
    std::snprintf(buf, sizeof(buf), "0x%08lX",
                  static_cast<unsigned long>(static_cast<uint32_t>(hr)));
    return std::string(buf);
}

static inline std::string formatFiniteFloat(double v) {
    char buf[32];
    const double clean = std::isfinite(v) ? v : 0.0;
    std::snprintf(buf, sizeof(buf), "%.6g", clean);
    return std::string(buf);
}

struct SessionMeta {
    int         schemaVersion  = 1;
    uint32_t    osMajor        = 0;
    uint32_t    osMinor        = 0;
    uint32_t    osBuild        = 0;
    std::string arch           = "x64";
    std::string mode           = "matrix";  // "matrix" or "single"
    std::string startedUtc;
    int         defaultSeconds = 8;
    std::string bundleName;                 // relative folder name, e.g. "s2-22631-20261206-185000"
};

struct LadderAttempt {
    SampleFormat format    = SampleFormat::Unknown;
    uint32_t     rate      = 0;
    uint16_t     channels  = 0;
    uint16_t     bits      = 0;
    int64_t      bufHns    = 0;
    int64_t      perHns    = 0;
    HRESULT      hr        = S_OK;
    std::string  hrName;
    bool         succeeded = false;
};

struct DescendantProc {
    uint32_t    pid       = 0;
    uint32_t    parentPid = 0;
    uint32_t    depth     = 0;
    std::string image;  // leaf exe name only
};

struct OperatorCheck {
    std::string targetStillPlayingInExclude;  // "", "yes", "no", "unsure"
    std::string targetAudibleDuringRun;       // "", "yes", "no", "unsure"
    std::string excludeWavHeardTarget;        // "", "yes", "no", "unsure", "skipped"
    std::string notes;
};

struct AppRunRecord {
    std::string                 slot;
    uint32_t                    runIndex             = 1;
    std::string                 timestampUtc;
    uint64_t                    hwnd                 = 0;
    uint32_t                    pid                  = 0;
    std::string                 image;               // leaf exe name only — NEVER a window title
    bool                        imageAccessDenied    = false;
    bool                        processTreeTruncated = false;
    std::vector<DescendantProc> descendants;
    int                         seconds              = 8;
    CaptureResult               inc;
    std::string                 incLastHrName;
    std::string                 incCaptureErrorName;
    std::vector<LadderAttempt>  incLadder;
    std::string                 incWavRelPath;       // relative path inside bundle, e.g. "wavs/..."
    CaptureResult               exc;
    std::string                 excLastHrName;
    std::string                 excCaptureErrorName;
    std::vector<LadderAttempt>  excLadder;
    std::string                 excWavRelPath;       // relative path inside bundle, e.g. "wavs/..."
    PassOutcome                 incOutcome           = PassOutcome::ActivationFailed;
    PassOutcome                 excOutcome           = PassOutcome::ActivationFailed;
    PairVerdict                 pairVerdict          = PairVerdict::NoVerdictInclude;
    OperatorCheck               operatorCheck;
};

struct SlotSkippedRecord {
    std::string slot;
    std::string timestampUtc;
    std::string reason;
};

static inline std::string formatPassJson(const CaptureResult& r,
                                         PassOutcome outcome,
                                         const std::string& lastHrName,
                                         const std::string& captureErrorName,
                                         const std::vector<LadderAttempt>& ladder,
                                         const std::string& wavRelPath) {
    char num[256];
    std::string out = "{";
    out += "\"outcome\":\"" + std::string(passOutcomeName(outcome)) + "\"";
    out += ",\"conclusive\":" + std::string(conclusive(outcome) ? "true" : "false");
    out += ",\"activated\":" + std::string(r.activated ? "true" : "false");
    out += ",\"initialized\":" + std::string(r.initialized ? "true" : "false");
    out += ",\"ladderComplete\":" + std::string(r.ladderComplete ? "true" : "false");
    out += ",\"captured\":" + std::string(r.captured ? "true" : "false");
    out += ",\"lastHr\":\"" + formatHrHex(r.lastHr) + "\"";
    out += ",\"lastHrName\":\"" + jsonEscape(lastHrName) + "\"";
    out += ",\"captureError\":\"" + formatHrHex(r.captureError) + "\"";
    out += ",\"captureErrorName\":\"" + jsonEscape(captureErrorName) + "\"";

    if (r.initialized) {
        out += ",\"acceptedFormat\":{";
        out += "\"sampleFormat\":\"" + std::string(sampleFormatName(r.sampleFormat)) + "\"";
        std::snprintf(num, sizeof(num), ",\"rate\":%lu,\"channels\":%u,\"bits\":%u",
                      static_cast<unsigned long>(r.rate),
                      static_cast<unsigned int>(r.channels),
                      static_cast<unsigned int>(r.bits));
        out += num;
        std::snprintf(num, sizeof(num), ",\"bufferHns\":%lld,\"periodicityHns\":%lld",
                      static_cast<long long>(r.acceptedBufHns),
                      static_cast<long long>(r.acceptedPerHns));
        out += num;
        out += ",\"compatibleWithRt\":" + std::string(isRtFormatCompatible(r) ? "true" : "false");
        out += "}";
    } else {
        out += ",\"acceptedFormat\":null";
    }

    std::snprintf(num, sizeof(num),
                  ",\"framesSeen\":%llu,\"framesExpected\":%llu,\"framesSilentFlag\":%llu"
                  ",\"discontinuities\":%llu",
                  static_cast<unsigned long long>(r.framesSeen),
                  static_cast<unsigned long long>(r.framesExpected),
                  static_cast<unsigned long long>(r.framesSilentFlag),
                  static_cast<unsigned long long>(r.discontinuities));
    out += num;
    out += ",\"firstPacketDiscontinuity\":" + std::string(r.firstPacketDiscontinuity ? "true" : "false");
    std::snprintf(num, sizeof(num), ",\"peakAbs\":%ld", static_cast<long>(r.peakAbs));
    out += num;
    out += ",\"peakFloat\":" + formatFiniteFloat(static_cast<double>(r.peakFloat));
    std::snprintf(num, sizeof(num), ",\"nonFiniteSamples\":%llu",
                  static_cast<unsigned long long>(r.nonFiniteSamples));
    out += num;
    out += ",\"wavWritten\":" + std::string(r.wavWritten ? "true" : "false");
    out += ",\"wavPath\":\"" + jsonEscape(r.wavWritten ? wavRelPath : std::string()) + "\"";
    out += ",\"staleWavPresent\":" + std::string(r.staleWavPresent ? "true" : "false");

    out += ",\"ladder\":[";
    for (size_t i = 0; i < ladder.size(); ++i) {
        const LadderAttempt& a = ladder[i];
        if (i > 0u) out += ",";
        out += "{\"sampleFormat\":\"" + std::string(sampleFormatName(a.format)) + "\"";
        std::snprintf(num, sizeof(num),
                      ",\"rate\":%lu,\"channels\":%u,\"bits\":%u"
                      ",\"bufferHns\":%lld,\"periodicityHns\":%lld",
                      static_cast<unsigned long>(a.rate),
                      static_cast<unsigned int>(a.channels),
                      static_cast<unsigned int>(a.bits),
                      static_cast<long long>(a.bufHns),
                      static_cast<long long>(a.perHns));
        out += num;
        out += ",\"hr\":\"" + formatHrHex(a.hr) + "\"";
        out += ",\"hrName\":\"" + jsonEscape(a.hrName) + "\"";
        out += ",\"succeeded\":" + std::string(a.succeeded ? "true" : "false") + "}";
    }
    out += "]}";
    return out;
}

static inline std::string formatSessionStartJsonl(const SessionMeta& m) {
    char num[128];
    std::string out = "{";
    std::snprintf(num, sizeof(num), "\"schemaVersion\":%d", m.schemaVersion);
    out += num;
    out += ",\"type\":\"session_start\"";
    out += ",\"bundleName\":\"" + jsonEscape(m.bundleName) + "\"";
    out += ",\"startedUtc\":\"" + jsonEscape(m.startedUtc) + "\"";
    out += ",\"mode\":\"" + jsonEscape(m.mode) + "\"";
    out += ",\"arch\":\"" + jsonEscape(m.arch) + "\"";
    std::snprintf(num, sizeof(num), ",\"defaultSeconds\":%d", m.defaultSeconds);
    out += num;
    std::snprintf(num, sizeof(num),
                  ",\"os\":{\"major\":%lu,\"minor\":%lu,\"build\":%lu,\"belowDocumentedFloor\":%s}",
                  static_cast<unsigned long>(m.osMajor),
                  static_cast<unsigned long>(m.osMinor),
                  static_cast<unsigned long>(m.osBuild),
                  (m.osBuild > 0u && m.osBuild < 20348u) ? "true" : "false");
    out += num;
    out += "}";
    return out;
}

static inline std::string formatAppRunJsonl(const AppRunRecord& rec) {
    char num[128];
    std::string out = "{\"schemaVersion\":1,\"type\":\"app_run\"";
    out += ",\"slot\":\"" + jsonEscape(rec.slot) + "\"";
    std::snprintf(num, sizeof(num), ",\"runIndex\":%lu", static_cast<unsigned long>(rec.runIndex));
    out += num;
    out += ",\"timestampUtc\":\"" + jsonEscape(rec.timestampUtc) + "\"";
    std::snprintf(num, sizeof(num), ",\"seconds\":%d", rec.seconds);
    out += num;

    out += ",\"target\":{";
    std::snprintf(num, sizeof(num), "\"hwnd\":\"0x%016llX\",\"pid\":%lu",
                  static_cast<unsigned long long>(rec.hwnd),
                  static_cast<unsigned long>(rec.pid));
    out += num;
    out += ",\"image\":\"" + jsonEscape(rec.image) + "\"";
    out += ",\"imageAccessDenied\":" + std::string(rec.imageAccessDenied ? "true" : "false");
    out += ",\"processTreeTruncated\":" + std::string(rec.processTreeTruncated ? "true" : "false");
    out += ",\"descendants\":[";
    for (size_t i = 0; i < rec.descendants.size(); ++i) {
        const DescendantProc& d = rec.descendants[i];
        if (i > 0u) out += ",";
        std::snprintf(num, sizeof(num), "{\"pid\":%lu,\"parentPid\":%lu,\"depth\":%lu",
                      static_cast<unsigned long>(d.pid),
                      static_cast<unsigned long>(d.parentPid),
                      static_cast<unsigned long>(d.depth));
        out += num;
        out += ",\"image\":\"" + jsonEscape(d.image) + "\"}";
    }
    out += "]}";

    out += ",\"include\":" + formatPassJson(rec.inc, rec.incOutcome, rec.incLastHrName,
                                            rec.incCaptureErrorName, rec.incLadder,
                                            rec.incWavRelPath);
    out += ",\"exclude\":" + formatPassJson(rec.exc, rec.excOutcome, rec.excLastHrName,
                                            rec.excCaptureErrorName, rec.excLadder,
                                            rec.excWavRelPath);
    out += ",\"pairVerdict\":\"" + std::string(pairVerdictName(rec.pairVerdict)) + "\"";

    out += ",\"operatorCheck\":{";
    out += "\"targetStillPlayingInExclude\":\"" + jsonEscape(rec.operatorCheck.targetStillPlayingInExclude) + "\"";
    out += ",\"targetAudibleDuringRun\":\"" + jsonEscape(rec.operatorCheck.targetAudibleDuringRun) + "\"";
    out += ",\"excludeWavHeardTarget\":\"" + jsonEscape(rec.operatorCheck.excludeWavHeardTarget) + "\"";
    out += ",\"notes\":\"" + jsonEscape(rec.operatorCheck.notes) + "\"";
    out += "}}";
    return out;
}

static inline std::string formatSlotSkippedJsonl(const SlotSkippedRecord& rec) {
    std::string out = "{\"schemaVersion\":1,\"type\":\"slot_skipped\"";
    out += ",\"slot\":\"" + jsonEscape(rec.slot) + "\"";
    out += ",\"timestampUtc\":\"" + jsonEscape(rec.timestampUtc) + "\"";
    out += ",\"reason\":\"" + jsonEscape(rec.reason) + "\"}";
    return out;
}

static inline std::string formatSessionEndJsonl(const SessionMeta& m,
                                                size_t measuredCount,
                                                size_t skippedCount,
                                                const std::string& endedUtc) {
    char num[128];
    std::string out = "{";
    std::snprintf(num, sizeof(num), "\"schemaVersion\":%d", m.schemaVersion);
    out += num;
    out += ",\"type\":\"session_end\"";
    out += ",\"bundleName\":\"" + jsonEscape(m.bundleName) + "\"";
    out += ",\"endedUtc\":\"" + jsonEscape(endedUtc) + "\"";
    std::snprintf(num, sizeof(num), ",\"measuredRuns\":%llu,\"skippedSlots\":%llu",
                  static_cast<unsigned long long>(measuredCount),
                  static_cast<unsigned long long>(skippedCount));
    out += num;
    out += "}";
    return out;
}

static inline std::string formatAcceptedSummary(const CaptureResult& r) {
    if (!r.initialized) return "none";
    char buf[128];
    std::snprintf(buf, sizeof(buf), "%s %luHz %uch %ub (buf=%lld per=%lld)",
                  sampleFormatName(r.sampleFormat),
                  static_cast<unsigned long>(r.rate),
                  static_cast<unsigned int>(r.channels),
                  static_cast<unsigned int>(r.bits),
                  static_cast<long long>(r.acceptedBufHns),
                  static_cast<long long>(r.acceptedPerHns));
    return std::string(buf);
}

static inline std::string formatOperatorCheckShort(const OperatorCheck& c) {
    std::vector<std::string> parts;
    if (!c.targetStillPlayingInExclude.empty()) {
        parts.push_back("playing_in_exc=" + c.targetStillPlayingInExclude);
    }
    if (!c.targetAudibleDuringRun.empty()) {
        parts.push_back("audible=" + c.targetAudibleDuringRun);
    }
    if (!c.excludeWavHeardTarget.empty()) {
        parts.push_back("exc_wav_target=" + c.excludeWavHeardTarget);
    }
    if (parts.empty()) return "—";
    std::string out;
    for (size_t i = 0; i < parts.size(); ++i) {
        if (i > 0u) out += "; ";
        out += parts[i];
    }
    return out;
}

static inline std::string formatSummaryMarkdown(const SessionMeta& m,
                                                const std::vector<AppRunRecord>& runs,
                                                const std::vector<SlotSkippedRecord>& skips) {
    char buf[256];
    std::string md;
    md += "# S2 Windows Application Loopback Probe — Run Summary\n\n";
    md += "- **Bundle:** `" + mdEscapeCell(m.bundleName) + "`\n";
    md += "- **Started (UTC):** `" + mdEscapeCell(m.startedUtc) + "`\n";
    std::snprintf(buf, sizeof(buf), "- **OS Build:** `%lu.%lu.%lu` (`%s`)\n",
                  static_cast<unsigned long>(m.osMajor),
                  static_cast<unsigned long>(m.osMinor),
                  static_cast<unsigned long>(m.osBuild),
                  mdEscapeCell(m.arch).c_str());
    md += buf;

    bool anyConclusive = false;
    bool anyRtCompatible = false;
    std::vector<std::string> acceptedFormats;
    for (const AppRunRecord& r : runs) {
        if (conclusive(r.incOutcome) || conclusive(r.excOutcome)) {
            anyConclusive = true;
        }
        if (isRtFormatCompatible(r.inc) || isRtFormatCompatible(r.exc)) {
            anyRtCompatible = true;
        }
        for (const CaptureResult* p : {&r.inc, &r.exc}) {
            if (p->initialized) {
                std::string desc = formatAcceptedSummary(*p);
                bool seen = false;
                for (const std::string& existing : acceptedFormats) {
                    if (existing == desc) { seen = true; break; }
                }
                if (!seen) acceptedFormats.push_back(desc);
            }
        }
    }

    md += "\n## Risk 3 — Windows Build Floor Assessment\n\n";
    if (m.osBuild == 0u) {
        md += "- **Status:** OS build could not be read (`RtlGetVersion` returned 0). Risk 3 unsettled.\n";
    } else if (m.osBuild < 20348u) {
        if (anyConclusive) {
            std::snprintf(buf, sizeof(buf),
                          "- **Status:** Build `%lu` (< 20348) achieved at least one conclusive capture pass. "
                          "Evidence that `20348` is an SDK floor rather than a hard runtime floor.\n",
                          static_cast<unsigned long>(m.osBuild));
            md += buf;
        } else {
            std::snprintf(buf, sizeof(buf),
                          "- **Status:** Build `%lu` (< 20348) produced **no conclusive pass**. "
                          "Floor remains unsettled or >= 20348; inspect `results.jsonl` ladder HRESULTs.\n",
                          static_cast<unsigned long>(m.osBuild));
            md += buf;
        }
    } else {
        std::snprintf(buf, sizeof(buf),
                      "- **Status:** Measured machine is build `%lu` (>= 20348). "
                      "**Windows 10 22H2 (19045) is UNMEASURED** on this machine; "
                      "keep `kWindowsProcessLoopbackFloorBuild = 20348` unless Win 10 hardware is probed separately.\n",
                      static_cast<unsigned long>(m.osBuild));
        md += buf;
    }

    md += "\n## Accepted `Initialize()` Formats (#74 Input)\n\n";
    if (acceptedFormats.empty()) {
        md += "- None (no pass succeeded `IAudioClient::Initialize`).\n";
    } else {
        for (const std::string& f : acceptedFormats) {
            md += "- `" + mdEscapeCell(f) + "`\n";
        }
        md += std::string("- **Direct `rt::acceptsSourceFormat` (48 kHz float32) compatible:** ")
            + (anyRtCompatible ? "**YES**\n" : "**NO** (PCM16 fallback taken — #74 needs int16->float32 conversion)\n");
    }

    // Collect latest run per slot (preserving first-seen order) and retry history.
    std::vector<std::string> slotOrder;
    for (const AppRunRecord& r : runs) {
        bool seen = false;
        for (const std::string& s : slotOrder) {
            if (s == r.slot) { seen = true; break; }
        }
        if (!seen) slotOrder.push_back(r.slot);
    }

    md += "\n## Per-App Matrix (Latest Run per Slot)\n\n";
    md += "| Slot | Image (PID) | Runs | Include | Exclude | Accepted Format | RT Float32 | Pair Verdict | Operator Check | Notes |\n";
    md += "|---|---|---|---|---|---|---|---|---|---|\n";

    std::vector<const AppRunRecord*> retries;
    for (const std::string& slot : slotOrder) {
        size_t count = 0;
        const AppRunRecord* latest = nullptr;
        for (const AppRunRecord& r : runs) {
            if (r.slot == slot) {
                if (latest != nullptr) retries.push_back(latest);
                latest = &r;
                ++count;
            }
        }
        if (latest == nullptr) continue;
        std::string imgCell = mdEscapeCell(latest->image.empty() ? "(unknown)" : latest->image)
                            + " (" + std::to_string(latest->pid) + ")";
        const CaptureResult& fmtPass = latest->inc.initialized ? latest->inc : latest->exc;
        std::string fmtCell = formatAcceptedSummary(fmtPass);
        bool rtOk = isRtFormatCompatible(fmtPass);
        md += "| " + mdEscapeCell(latest->slot)
            + " | " + imgCell
            + " | " + std::to_string(count)
            + " | " + passOutcomeName(latest->incOutcome)
            + " | " + passOutcomeName(latest->excOutcome)
            + " | " + mdEscapeCell(fmtCell)
            + " | " + std::string(rtOk ? "yes" : "no")
            + " | " + pairVerdictName(latest->pairVerdict)
            + " | " + mdEscapeCell(formatOperatorCheckShort(latest->operatorCheck))
            + " | " + mdEscapeCell(latest->operatorCheck.notes.empty() ? "—" : latest->operatorCheck.notes)
            + " |\n";
    }

    for (const SlotSkippedRecord& sk : skips) {
        bool alsoRan = false;
        for (const std::string& s : slotOrder) {
            if (s == sk.slot) { alsoRan = true; break; }
        }
        if (alsoRan) continue;
        md += "| " + mdEscapeCell(sk.slot)
            + " | — | 0 | skipped | skipped | — | — | — | — | "
            + mdEscapeCell(sk.reason.empty() ? "skipped" : sk.reason) + " |\n";
    }

    if (!retries.empty()) {
        md += "\n## Prior Attempts (Retried Slots)\n\n";
        md += "| Slot | Run # | Image (PID) | Include | Exclude | Pair Verdict | Notes |\n";
        md += "|---|---|---|---|---|---|---|\n";
        for (const AppRunRecord* r : retries) {
            md += "| " + mdEscapeCell(r->slot)
                + " | " + std::to_string(r->runIndex)
                + " | " + mdEscapeCell(r->image.empty() ? "(unknown)" : r->image) + " (" + std::to_string(r->pid) + ")"
                + " | " + passOutcomeName(r->incOutcome)
                + " | " + passOutcomeName(r->excOutcome)
                + " | " + pairVerdictName(r->pairVerdict)
                + " | " + mdEscapeCell(r->operatorCheck.notes.empty() ? "—" : r->operatorCheck.notes)
                + " |\n";
        }
    }

    md += "\n## Transfer Instructions\n\n";
    md += "Copy `results.jsonl`, `summary.md`, and `s2probe.log` from this folder back to macOS for Stage 2 intake (WAV files under `wavs/` stay local for ear verification unless needed).\n";
    return md;
}

#endif  // CONCORD_S2_REPORT_H_
