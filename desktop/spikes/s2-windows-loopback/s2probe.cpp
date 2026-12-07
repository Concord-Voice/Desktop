// S2 — Windows Application Loopback capture probe (ADR-0043 § Verification).
//
// STANDALONE. No Node, no Electron, no Concord code. Cross-compiles statically on
// macOS via MinGW-w64 (zero non-OS DLLs) or builds natively in a Visual Studio
// Developer Command Prompt with build.cmd.
//
// Double-click s2probe.exe (or run with no arguments / --matrix) for the guided
// 6-app hardware matrix that writes a self-contained intake bundle under
// s2-results\s2-<build>-<timestamp>\ (results.jsonl, summary.md, s2probe.log, wavs\).
//
// THIS FILE DELIBERATELY DOES NOT INCLUDE <audioclientactivationparams.h> or <ksmedia.h>.
// Activation structs and KSDATAFORMAT_SUBFORMAT_IEEE_FLOAT are declared locally so
// the build machine's SDK version never gates a measurement about the target OS runtime.
//
// PRIVACY INVARIANT: Window titles are displayed on live stdout ONLY during window
// selection (consoleOnlyPrintf) and are NEVER written to results.jsonl, summary.md,
// or s2probe.log. Usernames, hostnames, and absolute user-profile paths are omitted
// from structured files.

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <mmreg.h>
#include <objbase.h>
#include <objidl.h>
#include <propidl.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <tlhelp32.h>
#include <psapi.h>
#include <shellapi.h>
#include <share.h>
#include <io.h>

#include <cctype>
#include <cerrno>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cwchar>
#include <algorithm>
#include <queue>
#include <string>
#include <unordered_set>
#include <vector>

#include "verdict.h"
#include "report.h"

// ---------------------------------------------------------------------------
// Local declarations of the process-loopback activation ABI and float32 GUID.
// Mirrors <audioclientactivationparams.h> (SDK 10.0.20348.0) and <ksmedia.h>
// without pulling either header into the build.
// ---------------------------------------------------------------------------

typedef enum PROCESS_LOOPBACK_MODE_LOCAL {
    PLM_INCLUDE_TARGET_PROCESS_TREE = 0,
    PLM_EXCLUDE_TARGET_PROCESS_TREE = 1
} PROCESS_LOOPBACK_MODE_LOCAL;

typedef struct AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS_LOCAL {
    DWORD                       TargetProcessId;
    PROCESS_LOOPBACK_MODE_LOCAL ProcessLoopbackMode;
} AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS_LOCAL;

typedef enum AUDIOCLIENT_ACTIVATION_TYPE_LOCAL {
    ACTIVATION_TYPE_DEFAULT          = 0,
    ACTIVATION_TYPE_PROCESS_LOOPBACK = 1
} AUDIOCLIENT_ACTIVATION_TYPE_LOCAL;

typedef struct AUDIOCLIENT_ACTIVATION_PARAMS_LOCAL {
    AUDIOCLIENT_ACTIVATION_TYPE_LOCAL ActivationType;
    union {
        AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS_LOCAL ProcessLoopbackParams;
    };
} AUDIOCLIENT_ACTIVATION_PARAMS_LOCAL;

static const wchar_t* const kProcessLoopbackDeviceId = L"VAD\\Process_Loopback";

// KSDATAFORMAT_SUBFORMAT_IEEE_FLOAT = {00000003-0000-0010-8000-00aa00389b71}
static constexpr GUID kSubformatIeeeFloat = {
    0x00000003u, 0x0000u, 0x0010u,
    { 0x80u, 0x00u, 0x00u, 0xAAu, 0x00u, 0x38u, 0x9Bu, 0x71u }
};
static constexpr DWORD kSpeakerMaskStereo = 0x00000003u;  // FRONT_LEFT | FRONT_RIGHT
static constexpr DWORD kSpeakerMaskMono   = 0x00000004u;  // FRONT_CENTER

static_assert(sizeof(WAVEFORMATEX) == 18, "WAVEFORMATEX ABI packing mismatch");
static_assert(sizeof(WAVEFORMATEXTENSIBLE) == 40, "WAVEFORMATEXTENSIBLE ABI packing mismatch");

// ---------------------------------------------------------------------------
// Logging & privacy-separated console output
// ---------------------------------------------------------------------------

static FILE* g_logFile = nullptr;

#if defined(__GNUC__) || defined(__clang__)
#  define S2_PRINTF_ATTR(fmtIdx, argIdx) __attribute__((format(printf, fmtIdx, argIdx)))
#else
#  define S2_PRINTF_ATTR(fmtIdx, argIdx)
#endif

static std::string vformatString(const char* fmt, va_list ap) {
    char stackBuf[2048];
    va_list copy;
    va_copy(copy, ap);
    int n = std::vsnprintf(stackBuf, sizeof(stackBuf), fmt, ap);
    if (n < 0) {
        va_end(copy);
        return std::string();
    }
    if (static_cast<size_t>(n) < sizeof(stackBuf)) {
        va_end(copy);
        return std::string(stackBuf, static_cast<size_t>(n));
    }
    std::string heap(static_cast<size_t>(n) + 1u, '\0');
    std::vsnprintf(&heap[0], heap.size(), fmt, copy);
    va_end(copy);
    heap.resize(static_cast<size_t>(n));
    return heap;
}

// Writes ONLY to stdout. Used for window titles in the interactive picker,
// absolute on-disk paths (which contain usernames), and interactive prompts.
static void S2_PRINTF_ATTR(1, 2) consoleOnlyPrintf(const char* fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    std::string text = vformatString(fmt, ap);
    va_end(ap);
    if (!text.empty()) {
        std::fwrite(text.data(), 1, text.size(), stdout);
        std::fflush(stdout);
    }
}

// Writes to stdout AND tees to s2probe.log (when a bundle is open).
// NEVER pass window titles, usernames, hostnames, or absolute user paths here.
static void S2_PRINTF_ATTR(1, 2) logPrintf(const char* fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    std::string text = vformatString(fmt, ap);
    va_end(ap);
    if (!text.empty()) {
        std::fwrite(text.data(), 1, text.size(), stdout);
        std::fflush(stdout);
        if (g_logFile != nullptr) {
            std::fwrite(text.data(), 1, text.size(), g_logFile);
            std::fflush(g_logFile);
        }
    }
}

// ---------------------------------------------------------------------------
// UTF-8 / UTF-16 & filesystem helpers (wide Win32 APIs throughout)
// ---------------------------------------------------------------------------

static std::string utf16ToUtf8(const wchar_t* w) {
    if (w == nullptr || w[0] == L'\0') return std::string();
    int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
    if (n <= 1) return std::string();
    std::string out(static_cast<size_t>(n), '\0');
    WideCharToMultiByte(CP_UTF8, 0, w, -1, &out[0], n, nullptr, nullptr);
    out.resize(static_cast<size_t>(n - 1));
    return out;
}

static std::wstring utf8ToUtf16(const std::string& s) {
    if (s.empty()) return std::wstring();
    int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, nullptr, 0);
    if (n <= 1) return std::wstring();
    std::wstring out(static_cast<size_t>(n), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, &out[0], n);
    out.resize(static_cast<size_t>(n - 1));
    return out;
}

static std::wstring getExeDir() {
    std::wstring buf(512, L'\0');
    for (;;) {
        DWORD got = GetModuleFileNameW(nullptr, &buf[0], static_cast<DWORD>(buf.size()));
        if (got == 0) return L".";
        if (got < buf.size() - 1) {
            buf.resize(got);
            break;
        }
        if (buf.size() >= 32768u) return L".";
        buf.resize(buf.size() * 2u);
    }
    size_t pos = buf.find_last_of(L"\\/");
    if (pos == std::wstring::npos) return L".";
    return buf.substr(0, pos);
}

static std::wstring getEnvWide(const wchar_t* name) {
    DWORD needed = GetEnvironmentVariableW(name, nullptr, 0);
    if (needed == 0) return std::wstring();
    std::wstring out(needed, L'\0');
    DWORD got = GetEnvironmentVariableW(name, &out[0], needed);
    if (got == 0 || got >= needed) return std::wstring();
    out.resize(got);
    return out;
}

static bool isDirectoryW(const std::wstring& path) {
    DWORD attrs = GetFileAttributesW(path.c_str());
    return attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_DIRECTORY) != 0;
}

static bool ensureDirRecursiveW(const std::wstring& dir) {
    if (dir.empty()) return false;
    std::wstring norm = dir;
    for (wchar_t& ch : norm) {
        if (ch == L'/') ch = L'\\';
    }
    while (norm.size() > 3u && norm.back() == L'\\') {
        norm.pop_back();
    }
    if (isDirectoryW(norm)) return true;

    size_t start = 0;
    if (norm.size() >= 2u && norm[1] == L':') {
        start = (norm.size() >= 3u && norm[2] == L'\\') ? 3u : 2u;
    } else if (norm.size() >= 2u && norm[0] == L'\\' && norm[1] == L'\\') {
        // UNC \\server\share\...
        size_t s1 = norm.find(L'\\', 2u);
        if (s1 == std::wstring::npos) return false;
        size_t s2 = norm.find(L'\\', s1 + 1u);
        if (s2 == std::wstring::npos) return isDirectoryW(norm);
        start = s2 + 1u;
    }

    for (size_t i = start; i <= norm.size(); ++i) {
        if (i == norm.size() || norm[i] == L'\\') {
            std::wstring sub = norm.substr(0, i);
            if (!sub.empty() && !isDirectoryW(sub)) {
                if (!CreateDirectoryW(sub.c_str(), nullptr)) {
                    DWORD err = GetLastError();
                    if (err != ERROR_ALREADY_EXISTS || !isDirectoryW(sub)) {
                        return false;
                    }
                }
            }
        }
    }
    return isDirectoryW(norm);
}

static std::string utcIsoNow() {
    SYSTEMTIME st;
    GetSystemTime(&st);
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%04u-%02u-%02uT%02u:%02u:%02uZ",
                  st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond);
    return std::string(buf);
}

static std::string utcStampNow() {
    SYSTEMTIME st;
    GetSystemTime(&st);
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%04u%02u%02u-%02u%02u%02u",
                  st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond);
    return std::string(buf);
}

static std::string sanitizeFileToken(const std::string& s) {
    std::string out;
    for (unsigned char c : s) {
        if (std::isalnum(c) || c == '_' || c == '-') {
            out.push_back(static_cast<char>(std::tolower(c)));
        } else if (c == ' ' || c == '.') {
            out.push_back('-');
        }
    }
    if (out.empty()) out = "custom";
    if (out.size() > 32u) out.resize(32u);
    return out;
}

// ---------------------------------------------------------------------------
// Bundle Writer (crash-safe results.jsonl, atomic summary.md, flushed log)
// ---------------------------------------------------------------------------

struct BundleWriter {
    bool         active = false;
    std::wstring bundleDir;
    std::wstring wavsDir;
    std::wstring jsonlPath;
    std::wstring summaryPath;
    std::wstring summaryTmpPath;
    std::wstring logPath;
    std::string  bundleName;

    bool open(const std::wstring& explicitOutDir, DWORD osBuild) {
        std::wstring baseDir;
        if (!explicitOutDir.empty()) {
            baseDir = explicitOutDir;
            if (!ensureDirRecursiveW(baseDir)) {
                consoleOnlyPrintf("FATAL: cannot create --out-dir (Win32 error %lu).\n",
                                  static_cast<unsigned long>(GetLastError()));
                return false;
            }
        } else {
            baseDir = getExeDir() + L"\\s2-results";
            if (!ensureDirRecursiveW(baseDir)) {
                std::wstring profile = getEnvWide(L"USERPROFILE");
                if (!profile.empty()) {
                    std::wstring fallback = profile + L"\\Desktop\\s2-results";
                    consoleOnlyPrintf("WARNING: directory next to s2probe.exe is not writable; "
                                      "falling back to Desktop\\s2-results.\n");
                    if (ensureDirRecursiveW(fallback)) {
                        baseDir = fallback;
                    } else {
                        consoleOnlyPrintf("FATAL: cannot create results folder (Win32 error %lu).\n",
                                          static_cast<unsigned long>(GetLastError()));
                        return false;
                    }
                } else {
                    consoleOnlyPrintf("FATAL: cannot create results folder (Win32 error %lu).\n",
                                      static_cast<unsigned long>(GetLastError()));
                    return false;
                }
            }
        }

        const std::string stamp = utcStampNow();
        char baseNameBuf[64];
        std::snprintf(baseNameBuf, sizeof(baseNameBuf), "s2-%lu-%s",
                      static_cast<unsigned long>(osBuild), stamp.c_str());

        bool created = false;
        for (int suffix = 1; suffix <= 99; ++suffix) {
            std::string candidate = (suffix == 1)
                ? std::string(baseNameBuf)
                : (std::string(baseNameBuf) + "-" + std::to_string(suffix));
            std::wstring candW = baseDir + L"\\" + utf8ToUtf16(candidate);
            if (CreateDirectoryW(candW.c_str(), nullptr)) {
                bundleDir = candW;
                bundleName = candidate;
                created = true;
                break;
            }
            DWORD err = GetLastError();
            if (err != ERROR_ALREADY_EXISTS) {
                consoleOnlyPrintf("FATAL: could not create bundle folder (Win32 error %lu).\n",
                                  static_cast<unsigned long>(err));
                return false;
            }
        }
        if (!created) {
            consoleOnlyPrintf("FATAL: could not allocate a unique bundle directory name.\n");
            return false;
        }

        wavsDir = bundleDir + L"\\wavs";
        if (!CreateDirectoryW(wavsDir.c_str(), nullptr)) {
            consoleOnlyPrintf("FATAL: could not create wavs/ directory (Win32 error %lu).\n",
                              static_cast<unsigned long>(GetLastError()));
            return false;
        }

        jsonlPath      = bundleDir + L"\\results.jsonl";
        summaryPath    = bundleDir + L"\\summary.md";
        summaryTmpPath = bundleDir + L"\\summary.md.tmp";
        logPath        = bundleDir + L"\\s2probe.log";

        g_logFile = _wfsopen(logPath.c_str(), L"ab", _SH_DENYNO);
        if (g_logFile == nullptr) {
            consoleOnlyPrintf("WARNING: could not open s2probe.log for writing.\n");
        }
        active = true;
        return true;
    }

    void close() {
        if (g_logFile != nullptr) {
            std::fflush(g_logFile);
            std::fclose(g_logFile);
            g_logFile = nullptr;
        }
        active = false;
    }

    bool appendJsonl(const std::string& line) const {
        if (!active) return false;
        FILE* f = _wfsopen(jsonlPath.c_str(), L"ab", _SH_DENYWR);
        if (f == nullptr) {
            logPrintf("  WARNING: failed to open results.jsonl for append.\n");
            return false;
        }
        bool ok = (std::fwrite(line.data(), 1, line.size(), f) == line.size())
               && (std::fwrite("\n", 1, 1, f) == 1u)
               && (std::fflush(f) == 0);
        bool closed = (std::fclose(f) == 0);
        if (!ok || !closed) {
            logPrintf("  WARNING: failed to write/flush results.jsonl.\n");
            return false;
        }
        return true;
    }

    bool writeSummary(const std::string& md) const {
        if (!active) return false;
        FILE* f = _wfsopen(summaryTmpPath.c_str(), L"wb", _SH_DENYRW);
        if (f == nullptr) {
            logPrintf("  WARNING: failed to open summary.md.tmp for write.\n");
            return false;
        }
        bool ok = (md.empty() || std::fwrite(md.data(), 1, md.size(), f) == md.size())
               && (std::fflush(f) == 0);
        bool closed = (std::fclose(f) == 0);
        if (!ok || !closed) {
            _wremove(summaryTmpPath.c_str());
            logPrintf("  WARNING: failed to flush summary.md.tmp.\n");
            return false;
        }
        for (int attempt = 0; attempt < 3; ++attempt) {
            if (MoveFileExW(summaryTmpPath.c_str(), summaryPath.c_str(),
                            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
                return true;
            }
            Sleep(50);
        }
        logPrintf("  WARNING: could not atomically replace summary.md; latest draft kept in summary.md.tmp.\n");
        return false;
    }
};

// ---------------------------------------------------------------------------
// Diagnostics & OS / Process helpers
// ---------------------------------------------------------------------------

static const char* hrName(HRESULT hr) {
    switch (hr) {
        case S_OK:                                  return "S_OK";
        // E_INVALIDARG (0x80070057) == HRESULT_FROM_WIN32(ERROR_INVALID_PARAMETER).
        case E_INVALIDARG:                          return "E_INVALIDARG / ERROR_INVALID_PARAMETER";
        case E_NOTIMPL:                             return "E_NOTIMPL";
        case E_ACCESSDENIED:                        return "E_ACCESSDENIED";
        case E_OUTOFMEMORY:                         return "E_OUTOFMEMORY";
        case E_POINTER:                             return "E_POINTER";
        case AUDCLNT_E_UNSUPPORTED_FORMAT:          return "AUDCLNT_E_UNSUPPORTED_FORMAT";
        case AUDCLNT_E_DEVICE_INVALIDATED:          return "AUDCLNT_E_DEVICE_INVALIDATED";
        case AUDCLNT_E_INVALID_DEVICE_PERIOD:       return "AUDCLNT_E_INVALID_DEVICE_PERIOD";
        case AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED:     return "AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED";
        case AUDCLNT_E_ENDPOINT_CREATE_FAILED:      return "AUDCLNT_E_ENDPOINT_CREATE_FAILED";
        case AUDCLNT_E_SERVICE_NOT_RUNNING:         return "AUDCLNT_E_SERVICE_NOT_RUNNING";
        case AUDCLNT_E_NOT_INITIALIZED:             return "AUDCLNT_E_NOT_INITIALIZED";
        case AUDCLNT_E_WRONG_ENDPOINT_TYPE:         return "AUDCLNT_E_WRONG_ENDPOINT_TYPE";
        case AUDCLNT_E_EXCLUSIVE_MODE_NOT_ALLOWED:  return "AUDCLNT_E_EXCLUSIVE_MODE_NOT_ALLOWED";
        case HRESULT_FROM_WIN32(ERROR_NOT_FOUND):   return "ERROR_NOT_FOUND";
        case HRESULT_FROM_WIN32(ERROR_NOT_SUPPORTED): return "ERROR_NOT_SUPPORTED";
        case HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND): return "ERROR_FILE_NOT_FOUND";
        case HRESULT_FROM_WIN32(WAIT_TIMEOUT):      return "WAIT_TIMEOUT";
        default:                                    return "(unrecognised)";
    }
}

static void reportHr(const char* what, HRESULT hr) {
    logPrintf("  %-42s hr=0x%08lX  %s\n", what,
              static_cast<unsigned long>(static_cast<uint32_t>(hr)), hrName(hr));
}

// RtlGetVersion (NOT GetVersionEx, which lies and reports 6.2 on unmanifested binaries).
static void queryOsVersion(DWORD* outMajor, DWORD* outMinor, DWORD* outBuild) {
    typedef LONG (WINAPI *RtlGetVersionFn)(PRTL_OSVERSIONINFOW);
    *outMajor = 0; *outMinor = 0; *outBuild = 0;
    HMODULE nt = GetModuleHandleW(L"ntdll.dll");
    if (nt == nullptr) return;
    RtlGetVersionFn fn = reinterpret_cast<RtlGetVersionFn>(
        reinterpret_cast<void*>(GetProcAddress(nt, "RtlGetVersion")));
    if (fn == nullptr) return;
    RTL_OSVERSIONINFOW vi;
    ZeroMemory(&vi, sizeof(vi));
    vi.dwOSVersionInfoSize = sizeof(vi);
    if (fn(&vi) != 0) return;
    *outMajor = vi.dwMajorVersion;
    *outMinor = vi.dwMinorVersion;
    *outBuild = vi.dwBuildNumber;
}

static void logOsVersion(DWORD major, DWORD minor, DWORD build) {
    if (build == 0) {
        logPrintf("OS build      : UNKNOWN (RtlGetVersion unavailable)\n");
        return;
    }
    logPrintf("OS build      : %lu.%lu.%lu   <-- RISK 3: documented floor is 20348\n",
              static_cast<unsigned long>(major),
              static_cast<unsigned long>(minor),
              static_cast<unsigned long>(build));
    if (build < 20348u) {
        logPrintf("                (BELOW the documented floor. If capture reaches a conclusive\n"
                  "                 verdict here, 20348 is an SDK floor rather than a runtime floor.)\n");
    }
}

static bool imageNameForPid(DWORD pid, std::string* outLeaf) {
    outLeaf->clear();
    HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (h == nullptr) return false;
    wchar_t buf[1024];
    DWORD n = static_cast<DWORD>(ARRAYSIZE(buf));
    BOOL ok = QueryFullProcessImageNameW(h, 0, buf, &n);
    CloseHandle(h);
    if (!ok) return false;
    const wchar_t* slash = std::wcsrchr(buf, L'\\');
    *outLeaf = utf16ToUtf8(slash != nullptr ? slash + 1 : buf);
    return true;
}

// Bounded BFS over a single Toolhelp snapshot (cap 64 descendants, visited-PID set)
// so grandchildren (e.g. launcher -> engine -> audio helper) are recorded for Risk 2.
static void collectDescendants(DWORD rootPid,
                               std::vector<DescendantProc>* out,
                               bool* truncated) {
    out->clear();
    *truncated = false;
    static constexpr size_t kMaxDescendants = 64u;

    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE_VALUE) {
        logPrintf("  (process snapshot unavailable)\n");
        return;
    }
    struct ProcSnap { DWORD pid; DWORD parentPid; std::string image; };
    std::vector<ProcSnap> all;
    PROCESSENTRY32W pe;
    pe.dwSize = sizeof(pe);
    if (Process32FirstW(snap, &pe)) {
        do {
            all.push_back({ pe.th32ProcessID, pe.th32ParentProcessID, utf16ToUtf8(pe.szExeFile) });
        } while (Process32NextW(snap, &pe));
    }
    CloseHandle(snap);

    std::unordered_set<DWORD> visited;
    visited.insert(rootPid);
    std::queue<std::pair<DWORD, uint32_t>> q;
    q.push({ rootPid, 0u });

    while (!q.empty()) {
        auto cur = q.front();
        q.pop();
        for (const ProcSnap& p : all) {
            if (p.parentPid != cur.first) continue;
            if (visited.count(p.pid) != 0u) continue;
            if (out->size() >= kMaxDescendants) {
                *truncated = true;
                return;
            }
            visited.insert(p.pid);
            DescendantProc dp;
            dp.pid       = static_cast<uint32_t>(p.pid);
            dp.parentPid = static_cast<uint32_t>(p.parentPid);
            dp.depth     = cur.second + 1u;
            dp.image     = p.image;
            out->push_back(dp);
            q.push({ p.pid, dp.depth });
        }
    }
}

static void logProcessTree(const std::vector<DescendantProc>& descendants, bool truncated) {
    if (descendants.empty()) {
        logPrintf("    (no descendant processes)\n");
        return;
    }
    for (const DescendantProc& d : descendants) {
        logPrintf("    depth=%u  pid=%-7lu  parent=%-7lu  %s\n",
                  static_cast<unsigned int>(d.depth),
                  static_cast<unsigned long>(d.pid),
                  static_cast<unsigned long>(d.parentPid),
                  d.image.c_str());
    }
    if (truncated) {
        logPrintf("    (descendant list truncated at %llu entries)\n",
                  static_cast<unsigned long long>(descendants.size()));
    }
}

// ---------------------------------------------------------------------------
// Visible top-level window enumeration (live console ONLY — never logged)
// ---------------------------------------------------------------------------

struct WindowEntry {
    HWND        hwnd;
    DWORD       pid;
    std::string image;
    std::string title;  // Displayed in console picker ONLY; never written to disk.
};

static BOOL CALLBACK collectWindowProc(HWND hwnd, LPARAM lparam) {
    auto* list = reinterpret_cast<std::vector<WindowEntry>*>(lparam);
    if (!IsWindowVisible(hwnd)) return TRUE;
    if (GetWindow(hwnd, GW_OWNER) != nullptr) return TRUE;
    wchar_t titleBuf[256];
    int len = GetWindowTextW(hwnd, titleBuf, 256);
    if (len == 0) return TRUE;
    DWORD pid = 0;
    GetWindowThreadProcessId(hwnd, &pid);
    if (pid == GetCurrentProcessId()) return TRUE;  // skip our own probe console
    std::string image;
    if (!imageNameForPid(pid, &image)) image = "(access denied)";
    list->push_back({ hwnd, pid, image, utf16ToUtf8(titleBuf) });
    return TRUE;
}

static std::vector<WindowEntry> listVisibleWindows() {
    std::vector<WindowEntry> list;
    EnumWindows(collectWindowProc, reinterpret_cast<LPARAM>(&list));
    return list;
}

// ---------------------------------------------------------------------------
// Activation completion handler (hand-rolled COM, zero WRL dependency)
// ---------------------------------------------------------------------------

class ActivateHandler : public IActivateAudioInterfaceCompletionHandler, public IAgileObject {
public:
    ActivateHandler() : refs_(1), done_(nullptr) {
        done_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    }
    virtual ~ActivateHandler() { if (done_ != nullptr) CloseHandle(done_); }

    HANDLE event() const { return done_; }

    STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override {
        if (ppv == nullptr) return E_POINTER;
        if (riid == __uuidof(IUnknown) || riid == __uuidof(IAgileObject)) {
            *ppv = static_cast<IAgileObject*>(this);
        } else if (riid == __uuidof(IActivateAudioInterfaceCompletionHandler)) {
            *ppv = static_cast<IActivateAudioInterfaceCompletionHandler*>(this);
        } else {
            *ppv = nullptr;
            return E_NOINTERFACE;
        }
        AddRef();
        return S_OK;
    }
    STDMETHODIMP_(ULONG) AddRef() override { return InterlockedIncrement(&refs_); }
    STDMETHODIMP_(ULONG) Release() override {
        LONG r = InterlockedDecrement(&refs_);
        if (r == 0) delete this;
        return static_cast<ULONG>(r);
    }
    STDMETHODIMP ActivateCompleted(IActivateAudioInterfaceAsyncOperation*) override {
        SetEvent(done_);
        return S_OK;
    }

private:
    LONG   refs_;
    HANDLE done_;
};

// ---------------------------------------------------------------------------
// Universal 16-bit PCM WAV writer (wide path, full error checking)
// ---------------------------------------------------------------------------

static bool writeWavPcm16W(const std::wstring& path,
                           const int16_t* pcm,
                           size_t sampleCount,
                           uint32_t rate,
                           uint16_t channels) {
    const size_t bytes = sampleCount * sizeof(int16_t);
    if (bytes > static_cast<size_t>(UINT32_MAX - 36u)) return false;

    FILE* f = nullptr;
    if (_wfopen_s(&f, path.c_str(), L"wb") != 0 || f == nullptr) return false;

    const uint16_t bits       = 16u;
    const uint16_t blockAlign = static_cast<uint16_t>(channels * 2u);
    const uint32_t byteRate   = rate * blockAlign;
    const uint32_t dataSize   = static_cast<uint32_t>(bytes);
    const uint32_t riffSize   = 36u + dataSize;
    const uint32_t fmtSize    = 16u;
    const uint16_t pcmTag     = 1u;

    bool ok = true;
    ok = ok && (std::fwrite("RIFF", 1, 4, f) == 4u);
    ok = ok && (std::fwrite(&riffSize, 4, 1, f) == 1u);
    ok = ok && (std::fwrite("WAVEfmt ", 1, 8, f) == 8u);
    ok = ok && (std::fwrite(&fmtSize, 4, 1, f) == 1u);
    ok = ok && (std::fwrite(&pcmTag, 2, 1, f) == 1u);
    ok = ok && (std::fwrite(&channels, 2, 1, f) == 1u);
    ok = ok && (std::fwrite(&rate, 4, 1, f) == 1u);
    ok = ok && (std::fwrite(&byteRate, 4, 1, f) == 1u);
    ok = ok && (std::fwrite(&blockAlign, 2, 1, f) == 1u);
    ok = ok && (std::fwrite(&bits, 2, 1, f) == 1u);
    ok = ok && (std::fwrite("data", 1, 4, f) == 4u);
    ok = ok && (std::fwrite(&dataSize, 4, 1, f) == 1u);
    ok = ok && (bytes == 0u || std::fwrite(pcm, 1, bytes, f) == bytes);

    const bool closed = (std::fclose(f) == 0);
    if (!ok || !closed) {
        _wremove(path.c_str());
        return false;
    }
    return true;
}

// ---------------------------------------------------------------------------
// WASAPI Process Loopback activation + format ladder + capture
// ---------------------------------------------------------------------------

struct FormatCandidate {
    SampleFormat format;
    uint32_t     rate;
    uint16_t     channels;
    uint16_t     bits;
};

struct TimingCandidate {
    REFERENCE_TIME buffer;
    REFERENCE_TIME periodicity;
};

static IAudioClient* activateLoopbackClient(DWORD pid,
                                            PROCESS_LOOPBACK_MODE_LOCAL mode,
                                            bool verbose,
                                            HRESULT* outHr) {
    *outHr = E_FAIL;

    AUDIOCLIENT_ACTIVATION_PARAMS_LOCAL params;
    ZeroMemory(&params, sizeof(params));
    params.ActivationType                            = ACTIVATION_TYPE_PROCESS_LOOPBACK;
    params.ProcessLoopbackParams.TargetProcessId     = pid;
    params.ProcessLoopbackParams.ProcessLoopbackMode = mode;

    // Never PropVariantClear this one: pBlobData points at stack memory.
    PROPVARIANT pv;
    PropVariantInit(&pv);
    pv.vt             = VT_BLOB;
    pv.blob.cbSize    = sizeof(params);
    pv.blob.pBlobData = reinterpret_cast<BYTE*>(&params);

    ActivateHandler* handler = new ActivateHandler();
    IActivateAudioInterfaceAsyncOperation* op = nullptr;

    HRESULT hr = ActivateAudioInterfaceAsync(kProcessLoopbackDeviceId,
                                             __uuidof(IAudioClient), &pv, handler, &op);
    if (verbose || FAILED(hr)) reportHr("ActivateAudioInterfaceAsync (dispatch)", hr);
    if (FAILED(hr)) { *outHr = hr; handler->Release(); return nullptr; }
    if (op == nullptr) { *outHr = E_POINTER; handler->Release(); return nullptr; }

    if (WaitForSingleObject(handler->event(), 5000) != WAIT_OBJECT_0) {
        logPrintf("  ActivateAudioInterfaceAsync never completed within 5s\n");
        if (op != nullptr) op->Release();
        handler->Release();
        *outHr = HRESULT_FROM_WIN32(WAIT_TIMEOUT);
        return nullptr;
    }

    HRESULT   activateHr = E_FAIL;
    IUnknown* punk       = nullptr;
    HRESULT   getHr      = op->GetActivateResult(&activateHr, &punk);
    if (verbose || FAILED(getHr) || FAILED(activateHr)) {
        reportHr("GetActivateResult (call)", getHr);
        reportHr("GetActivateResult (activation)", activateHr);
    }
    op->Release();
    handler->Release();
    if (FAILED(getHr))      { *outHr = getHr;      return nullptr; }
    if (FAILED(activateHr)) { *outHr = activateHr; return nullptr; }
    if (punk == nullptr)    { *outHr = E_POINTER;  return nullptr; }

    IAudioClient* client = nullptr;
    hr = punk->QueryInterface(__uuidof(IAudioClient), reinterpret_cast<void**>(&client));
    punk->Release();
    if (verbose || FAILED(hr)) reportHr("QueryInterface(IAudioClient)", hr);
    *outHr = hr;
    return SUCCEEDED(hr) ? client : nullptr;
}

static CaptureResult runCapture(DWORD targetPid,
                                PROCESS_LOOPBACK_MODE_LOCAL mode,
                                int seconds,
                                const std::wstring& wavPathW,
                                const std::string& wavDisplayRel,
                                std::vector<LadderAttempt>* outLadder) {
    CaptureResult res;
    if (outLadder != nullptr) outLadder->clear();

    if (!wavPathW.empty()) {
        errno = 0;
        if (_wremove(wavPathW.c_str()) != 0 && errno != ENOENT) {
            res.staleWavPresent = true;
            logPrintf("  WARNING: could not delete prior WAV %s (errno %d).\n"
                      "           Assume it is STILL THERE from an earlier run.\n",
                      wavDisplayRel.c_str(), errno);
        }
    }

    // Probe 48 kHz stereo float32 FIRST (matching rt::acceptsSourceFormat for #74),
    // then fall back to the original 16-bit PCM ladder.
    const FormatCandidate formats[] = {
        { SampleFormat::Float32Extensible, 48000u, 2u, 32u },
        { SampleFormat::Float32,           48000u, 2u, 32u },
        { SampleFormat::Pcm16,             48000u, 2u, 16u },
        { SampleFormat::Pcm16,             44100u, 2u, 16u },
        { SampleFormat::Pcm16,             48000u, 1u, 16u },
    };
    const TimingCandidate timings[] = {
        { 0,       0      },
        { 200000,  0      },
        { 200000,  200000 },
        { 1000000, 0      },
    };

    IAudioClient* client = nullptr;
    HRESULT       hr     = E_FAIL;
    bool          first  = true;

    for (size_t fi = 0; fi < ARRAYSIZE(formats) && client == nullptr; ++fi) {
        for (size_t ti = 0; ti < ARRAYSIZE(timings) && client == nullptr; ++ti) {
            IAudioClient* c = activateLoopbackClient(targetPid, mode, first, &hr);
            first = false;
            if (c == nullptr) {
                res.lastHr = hr;
                return res;
            }
            res.activated = true;

            WAVEFORMATEXTENSIBLE wfe;
            ZeroMemory(&wfe, sizeof(wfe));
            WAVEFORMATEX* wfPtr = &wfe.Format;
            wfe.Format.nChannels       = formats[fi].channels;
            wfe.Format.nSamplesPerSec  = formats[fi].rate;
            wfe.Format.wBitsPerSample  = formats[fi].bits;
            wfe.Format.nBlockAlign     = static_cast<WORD>(wfe.Format.nChannels * wfe.Format.wBitsPerSample / 8u);
            wfe.Format.nAvgBytesPerSec = wfe.Format.nSamplesPerSec * wfe.Format.nBlockAlign;

            if (formats[fi].format == SampleFormat::Float32Extensible) {
                wfe.Format.wFormatTag           = WAVE_FORMAT_EXTENSIBLE;
                wfe.Format.cbSize               = static_cast<WORD>(sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX));
                wfe.Samples.wValidBitsPerSample = 32u;
                wfe.dwChannelMask               = (formats[fi].channels == 1u) ? kSpeakerMaskMono : kSpeakerMaskStereo;
                wfe.SubFormat                   = kSubformatIeeeFloat;
            } else if (formats[fi].format == SampleFormat::Float32) {
                wfe.Format.wFormatTag = WAVE_FORMAT_IEEE_FLOAT;
                wfe.Format.cbSize     = 0;
            } else {
                wfe.Format.wFormatTag = WAVE_FORMAT_PCM;
                wfe.Format.cbSize     = 0;
            }

            hr = c->Initialize(AUDCLNT_SHAREMODE_SHARED,
                               AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                               timings[ti].buffer, timings[ti].periodicity, wfPtr, nullptr);
            logPrintf("  Initialize %-18s %5lu Hz %uch %ub  buf=%lld per=%lld  ->  hr=0x%08lX %s\n",
                      sampleFormatName(formats[fi].format),
                      static_cast<unsigned long>(formats[fi].rate),
                      static_cast<unsigned int>(formats[fi].channels),
                      static_cast<unsigned int>(formats[fi].bits),
                      static_cast<long long>(timings[ti].buffer),
                      static_cast<long long>(timings[ti].periodicity),
                      static_cast<unsigned long>(static_cast<uint32_t>(hr)),
                      hrName(hr));

            if (outLadder != nullptr) {
                LadderAttempt att;
                att.format    = formats[fi].format;
                att.rate      = formats[fi].rate;
                att.channels  = formats[fi].channels;
                att.bits      = formats[fi].bits;
                att.bufHns    = static_cast<int64_t>(timings[ti].buffer);
                att.perHns    = static_cast<int64_t>(timings[ti].periodicity);
                att.hr        = hr;
                att.hrName    = hrName(hr);
                att.succeeded = SUCCEEDED(hr);
                outLadder->push_back(att);
            }

            if (SUCCEEDED(hr)) {
                client             = c;
                res.sampleFormat   = formats[fi].format;
                res.rate           = formats[fi].rate;
                res.channels       = formats[fi].channels;
                res.bits           = formats[fi].bits;
                res.acceptedBufHns = static_cast<int64_t>(timings[ti].buffer);
                res.acceptedPerHns = static_cast<int64_t>(timings[ti].periodicity);
            } else {
                c->Release();
            }
        }
    }

    res.ladderComplete = true;
    res.lastHr = hr;
    if (client == nullptr) return res;
    res.initialized = true;

    HANDLE evt = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    if (evt == nullptr) {
        res.lastHr = HRESULT_FROM_WIN32(GetLastError());
        reportHr("CreateEventW", res.lastHr);
        client->Release();
        return res;
    }
    hr = client->SetEventHandle(evt);
    reportHr("SetEventHandle", hr);
    if (FAILED(hr)) { res.lastHr = hr; CloseHandle(evt); client->Release(); return res; }

    IAudioCaptureClient* capture = nullptr;
    hr = client->GetService(__uuidof(IAudioCaptureClient), reinterpret_cast<void**>(&capture));
    reportHr("GetService(IAudioCaptureClient)", hr);
    if (FAILED(hr)) { res.lastHr = hr; CloseHandle(evt); client->Release(); return res; }

    hr = client->Start();
    reportHr("Start", hr);
    if (FAILED(hr)) {
        res.lastHr = hr; capture->Release(); CloseHandle(evt); client->Release(); return res;
    }

    // Single 16-bit PCM capture buffer: float32 packets are converted on the fly so peak
    // RAM is halved and written WAVs play universally on Windows Media Player / QuickTime.
    res.framesExpected       = static_cast<uint64_t>(res.rate) * static_cast<uint64_t>(seconds);
    const size_t capSamples  = static_cast<size_t>(res.rate) * res.channels * static_cast<size_t>(seconds + 1);
    const size_t capBytes    = capSamples * sizeof(int16_t);
    int16_t*     pcm         = static_cast<int16_t*>(std::malloc(capBytes));
    size_t       usedSamples = 0;

    bool sawFirstPacket = false;
    const bool isFloat  = (res.sampleFormat == SampleFormat::Float32
                        || res.sampleFormat == SampleFormat::Float32Extensible);

    const ULONGLONG deadline = GetTickCount64() + static_cast<ULONGLONG>(seconds) * 1000ull;
    for (;;) {
        const ULONGLONG now = GetTickCount64();
        if (now >= deadline) break;
        const DWORD waitMs = static_cast<DWORD>(std::min<ULONGLONG>(500ull, deadline - now));
        if (WaitForSingleObject(evt, waitMs) != WAIT_OBJECT_0) continue;

        UINT32 packet = 0;
        hr = capture->GetNextPacketSize(&packet);
        if (FAILED(hr)) { res.captureError = hr; break; }
        while (SUCCEEDED(hr) && packet > 0) {
            BYTE*  data   = nullptr;
            UINT32 frames = 0;
            DWORD  flags  = 0;
            hr = capture->GetBuffer(&data, &frames, &flags, nullptr, nullptr);
            if (FAILED(hr)) { res.captureError = hr; break; }

            res.framesSeen += frames;
            if ((flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) != 0) {
                if (sawFirstPacket) { res.discontinuities += 1u; }
                else                { res.firstPacketDiscontinuity = true; }
            }
            sawFirstPacket = true;

            const bool   silentFlag = (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0;
            const size_t nSamples   = static_cast<size_t>(frames) * res.channels;

            if (silentFlag || data == nullptr) {
                if (silentFlag) res.framesSilentFlag += frames;
                if (pcm != nullptr && usedSamples < capSamples) {
                    const size_t toZero = std::min(nSamples, capSamples - usedSamples);
                    std::memset(pcm + usedSamples, 0, toZero * sizeof(int16_t));
                    usedSamples += toZero;
                }
            } else if (isFloat) {
                accumulateFloat32Samples(reinterpret_cast<const float*>(data),
                                         nSamples, pcm, capSamples, &usedSamples, &res);
            } else {
                const int16_t* s = reinterpret_cast<const int16_t*>(data);
                for (size_t i = 0; i < nSamples; ++i) {
                    const int32_t a = s[i] < 0 ? -static_cast<int32_t>(s[i]) : static_cast<int32_t>(s[i]);
                    if (a > res.peakAbs) res.peakAbs = a;
                }
                if (pcm != nullptr && usedSamples < capSamples) {
                    const size_t toCopy = std::min(nSamples, capSamples - usedSamples);
                    std::memcpy(pcm + usedSamples, s, toCopy * sizeof(int16_t));
                    usedSamples += toCopy;
                }
            }

            const HRESULT relHr = capture->ReleaseBuffer(frames);
            if (FAILED(relHr)) { res.captureError = relHr; break; }
            hr = capture->GetNextPacketSize(&packet);
            if (FAILED(hr)) { res.captureError = hr; break; }
        }
        if (FAILED(res.captureError)) break;
    }

    client->Stop();
    res.captured = true;

    if (wavPathW.empty()) {
        // No WAV requested.
    } else if (pcm == nullptr) {
        logPrintf("  NO WAV: could not allocate %llu bytes for capture buffer.\n",
                  static_cast<unsigned long long>(capBytes));
    } else if (usedSamples == 0u) {
        logPrintf("  NO WAV: this pass captured no audio, so nothing was written.\n");
    } else if (writeWavPcm16W(wavPathW, pcm, usedSamples, res.rate, res.channels)) {
        res.wavWritten      = true;
        res.staleWavPresent = false;
        logPrintf("  wrote %s (%llu bytes 16-bit PCM)\n",
                  wavDisplayRel.c_str(),
                  static_cast<unsigned long long>(usedSamples * sizeof(int16_t)));
    } else {
        logPrintf("  NO WAV: FAILED to write %s — partial file removed.\n", wavDisplayRel.c_str());
    }
    std::free(pcm);

    capture->Release();
    CloseHandle(evt);
    client->Release();
    return res;
}

// ---------------------------------------------------------------------------
// Console/log summaries (shared with verdict.h / report.h)
// ---------------------------------------------------------------------------

static void summarisePass(const char* label, const CaptureResult& r) {
    logPrintf("\n  [%s]\n", label);
    logPrintf("    activated        : %s\n", r.activated ? "yes" : "NO");
    logPrintf("    initialized      : %s", r.initialized ? "yes" : "NO");
    if (r.initialized) {
        logPrintf("  (%s, %lu Hz, %u ch, %u bit, buf=%lld per=%lld, rtFloat32=%s)",
                  sampleFormatName(r.sampleFormat),
                  static_cast<unsigned long>(r.rate),
                  static_cast<unsigned int>(r.channels),
                  static_cast<unsigned int>(r.bits),
                  static_cast<long long>(r.acceptedBufHns),
                  static_cast<long long>(r.acceptedPerHns),
                  isRtFormatCompatible(r) ? "YES" : "no");
    }
    logPrintf("\n");
    logPrintf("    frames captured  : %llu\n", static_cast<unsigned long long>(r.framesSeen));
    logPrintf("    frames silentflg : %llu\n", static_cast<unsigned long long>(r.framesSilentFlag));
    logPrintf("    discontinuities  : %llu%s\n",
              static_cast<unsigned long long>(r.discontinuities),
              r.discontinuities > 0u ? "  (excludes first packet)" : "");
    if (r.firstPacketDiscontinuity) {
        logPrintf("    first packet carried DATA_DISCONTINUITY (expected after Start(); not counted)\n");
    }
    if (r.framesExpected > 0u) {
        logPrintf("    coverage         : %llu of ~%llu frames (%.0f%%)\n",
                  static_cast<unsigned long long>(r.framesSeen),
                  static_cast<unsigned long long>(r.framesExpected),
                  100.0 * static_cast<double>(r.framesSeen) / static_cast<double>(r.framesExpected));
    }
    if (r.sampleFormat == SampleFormat::Float32 || r.sampleFormat == SampleFormat::Float32Extensible) {
        logPrintf("    peak |sample|    : %ld / 32767  (peakFloat=%s, nonFinite=%llu)\n",
                  static_cast<long>(r.peakAbs),
                  formatFiniteFloat(static_cast<double>(r.peakFloat)).c_str(),
                  static_cast<unsigned long long>(r.nonFiniteSamples));
    } else {
        logPrintf("    peak |sample|    : %ld / 32767\n", static_cast<long>(r.peakAbs));
    }

    const PassOutcome o = classify(r);
    switch (o) {
        case PassOutcome::ActivationFailed:
            logPrintf("    VERDICT          : ACTIVATION FAILED (hr=0x%08lX %s)\n",
                      static_cast<unsigned long>(static_cast<uint32_t>(r.lastHr)), hrName(r.lastHr));
            break;
        case PassOutcome::InitializeFailed:
            logPrintf("    VERDICT          : INITIALIZE FAILED (hr=0x%08lX %s) — every ladder rung rejected\n",
                      static_cast<unsigned long>(static_cast<uint32_t>(r.lastHr)), hrName(r.lastHr));
            break;
        case PassOutcome::SetupFailed:
            logPrintf("    VERDICT          : CAPTURE SETUP FAILED (hr=0x%08lX %s)\n",
                      static_cast<unsigned long>(static_cast<uint32_t>(r.lastHr)), hrName(r.lastHr));
            break;
        case PassOutcome::CaptureError:
            logPrintf("    VERDICT          : CAPTURE FAILED MID-STREAM (hr=0x%08lX %s)\n",
                      static_cast<unsigned long>(static_cast<uint32_t>(r.captureError)), hrName(r.captureError));
            break;
        case PassOutcome::NoData:
            logPrintf("    VERDICT          : NO DATA — stream started, zero packets arrived\n");
            break;
        case PassOutcome::Truncated:
            logPrintf("    VERDICT          : TRUNCATED — delivered <50%% of requested frames\n");
            break;
        case PassOutcome::CorruptSamples:
            logPrintf("    VERDICT          : CORRUPT SAMPLES — %llu non-finite float32 samples, zero finite audio\n",
                      static_cast<unsigned long long>(r.nonFiniteSamples));
            break;
        case PassOutcome::Discontinuous:
            logPrintf("    VERDICT          : INCONCLUSIVE — %llu mid-stream DATA_DISCONTINUITY packet(s), remainder silent\n",
                      static_cast<unsigned long long>(r.discontinuities));
            break;
        case PassOutcome::Silent:
            logPrintf("    VERDICT          : LIVE BUT SILENT (%llu finite zero frames)\n",
                      static_cast<unsigned long long>(r.framesSeen));
            break;
        case PassOutcome::Audio:
            logPrintf("    VERDICT          : AUDIO PRESENT\n");
            break;
    }
}

static void summarisePair(PairVerdict pv,
                          const CaptureResult& inc,
                          const CaptureResult& exc,
                          DWORD build) {
    logPrintf("\n  PAIR VERDICT: %s\n", pairVerdictName(pv));
    switch (pv) {
        case PairVerdict::NoVerdictInclude:
            logPrintf("    Include pass was not conclusive on build %lu. Do not read as silence.\n",
                      static_cast<unsigned long>(build));
            break;
        case PairVerdict::NoVerdictExclude:
            logPrintf("    Exclude control pass was not conclusive; pair cannot be read.\n");
            break;
        case PairVerdict::WorksConditional:
            logPrintf("    Include carried audio and exclude control was silent on build %lu.\n"
                      "    Confirm target kept playing throughout the ENTIRE exclude pass.\n",
                      static_cast<unsigned long>(build));
            break;
        case PairVerdict::Risk2Suspected:
            logPrintf("    Include was silent while exclude carried audio.\n"
                      "    Listen to the exclude WAV to check whether it is the target app or unrelated sound.\n");
            break;
        case PairVerdict::AmbiguousBothSilent:
            logPrintf("    Both passes were silent. Either nothing was playing, or include is live-but-silent.\n");
            break;
        case PairVerdict::NotNarrowingOrContaminated:
            logPrintf("    Both passes carried audio. Listen to the exclude WAV to distinguish system-mix vs background noise.\n");
            break;
    }
    if (inc.staleWavPresent || exc.staleWavPresent) {
        logPrintf("    CAUTION: a prior WAV could not be deleted before capture; do not trust stale audio.\n");
    }
}

// ---------------------------------------------------------------------------
// Interactive input helpers
// ---------------------------------------------------------------------------

static bool readPromptLine(std::string* out) {
    out->clear();
    char chunk[256];
    bool gotAny = false;
    while (std::fgets(chunk, sizeof(chunk), stdin) != nullptr) {
        gotAny = true;
        size_t len = std::strlen(chunk);
        bool hasNl = (len > 0u && chunk[len - 1u] == '\n');
        if (out->size() < 256u) {
            size_t take = std::min(len, 256u - out->size());
            out->append(chunk, take);
        }
        if (hasNl) break;
    }
    if (!gotAny) return false;
    while (!out->empty() && (out->back() == '\n' || out->back() == '\r'
                             || out->back() == ' ' || out->back() == '\t')) {
        out->pop_back();
    }
    size_t lead = 0;
    while (lead < out->size() && (out->at(lead) == ' ' || out->at(lead) == '\t')) {
        ++lead;
    }
    if (lead > 0u) out->erase(0, lead);
    return true;
}

static bool parseStrictUint(const std::string& s, unsigned long* outVal) {
    if (s.empty()) return false;
    for (unsigned char c : s) {
        if (!std::isdigit(c)) return false;
    }
    errno = 0;
    char* end = nullptr;
    unsigned long v = std::strtoul(s.c_str(), &end, 10);
    if (errno != 0 || end == nullptr || *end != '\0') return false;
    *outVal = v;
    return true;
}

static bool shouldPauseBeforeExit(bool matrixMode) {
    if (!_isatty(_fileno(stdin))) return false;
    DWORD mode = 0;
    if (!GetConsoleMode(GetStdHandle(STD_INPUT_HANDLE), &mode)) return false;
    if (matrixMode) return true;
    DWORD pids[2] = { 0, 0 };
    DWORD count = GetConsoleProcessList(pids, 2);
    return count == 1u;
}

static void pauseIfInteractive(bool matrixMode) {
    if (!shouldPauseBeforeExit(matrixMode)) return;
    consoleOnlyPrintf("\nPress Enter to close...");
    std::string dummy;
    readPromptLine(&dummy);
}

static char promptChoice(const char* question, const char* validLower, char defaultChar) {
    for (;;) {
        consoleOnlyPrintf("%s ", question);
        std::string line;
        if (!readPromptLine(&line)) return defaultChar;
        if (line.empty() && defaultChar != '\0') return defaultChar;
        if (line.size() == 1u) {
            char c = static_cast<char>(std::tolower(static_cast<unsigned char>(line[0])));
            if (std::strchr(validLower, c) != nullptr) return c;
        }
        consoleOnlyPrintf("  Please enter one of [%s].\n", validLower);
    }
}

static OperatorCheck runOperatorCheck(PairVerdict pv,
                                      const CaptureResult& exc,
                                      const std::wstring& incWavFull,
                                      const std::wstring& excWavFull) {
    OperatorCheck chk;
    consoleOnlyPrintf("\n  WAV files for ear check:\n");
    if (!incWavFull.empty()) consoleOnlyPrintf("    include: %s\n", utf16ToUtf8(incWavFull.c_str()).c_str());
    if (!excWavFull.empty()) consoleOnlyPrintf("    exclude: %s\n", utf16ToUtf8(excWavFull.c_str()).c_str());

    if (pv == PairVerdict::WorksConditional) {
        char c = promptChoice(
            "\n  Was the target app STILL playing audio throughout the ENTIRE exclude pass? [y/n/u]:",
            "ynu", 'u');
        chk.targetStillPlayingInExclude = (c == 'y') ? "yes" : (c == 'n' ? "no" : "unsure");
    } else if (pv == PairVerdict::AmbiguousBothSilent) {
        char c = promptChoice(
            "\n  Was the target app audible to your ears while this ran? [y/n/u]:",
            "ynu", 'u');
        chk.targetAudibleDuringRun = (c == 'y') ? "yes" : (c == 'n' ? "no" : "unsure");
    } else if ((pv == PairVerdict::Risk2Suspected || pv == PairVerdict::NotNarrowingOrContaminated)
               && exc.wavWritten) {
        char c = promptChoice(
            "\n  Listen to the EXCLUDE WAV above. Did it contain the target app's audio? [y/n/u/s(kip)]:",
            "ynus", 'u');
        chk.excludeWavHeardTarget = (c == 'y') ? "yes"
                                  : (c == 'n' ? "no" : (c == 's' ? "skipped" : "unsure"));
    }

    consoleOnlyPrintf("  Optional 1-line note saved to report (Enter to skip): ");
    std::string note;
    if (readPromptLine(&note)) {
        chk.notes = note;
    }
    return chk;
}

// ---------------------------------------------------------------------------
// Single target execution (shared by --matrix and CLI --hwnd/--pid)
// ---------------------------------------------------------------------------

static AppRunRecord executeTargetRun(const std::string& slot,
                                     uint32_t runIndex,
                                     HWND hwnd,
                                     DWORD pid,
                                     int seconds,
                                     DWORD build,
                                     const BundleWriter* bundle,
                                     const std::string& legacyPrefix) {
    AppRunRecord rec;
    rec.slot         = slot;
    rec.runIndex     = runIndex;
    rec.timestampUtc = utcIsoNow();
    rec.hwnd         = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(hwnd));
    rec.pid          = static_cast<uint32_t>(pid);
    rec.seconds      = seconds;

    logPrintf("\n=====================================================================\n");
    logPrintf("SLOT: %s (run #%lu)  |  target pid %lu\n",
              slot.c_str(), static_cast<unsigned long>(runIndex), static_cast<unsigned long>(pid));
    logPrintf("=====================================================================\n");

    if (imageNameForPid(pid, &rec.image)) {
        logPrintf("Target image  : %s\n", rec.image.c_str());
    } else {
        rec.imageAccessDenied = true;
        rec.image = "(access denied)";
        logPrintf("Target image  : (could not open process — elevated? try an admin prompt)\n");
    }

    logPrintf("Descendant process tree (BFS cap 64):\n");
    collectDescendants(pid, &rec.descendants, &rec.processTreeTruncated);
    logProcessTree(rec.descendants, rec.processTreeTruncated);

    std::wstring wavIncFull;
    std::wstring wavExcFull;
    if (bundle != nullptr && bundle->active) {
        const std::string tok = sanitizeFileToken(slot);
        char relInc[160];
        char relExc[160];
        std::snprintf(relInc, sizeof(relInc), "wavs/%s-run%lu-include-pid%lu.wav",
                      tok.c_str(), static_cast<unsigned long>(runIndex), static_cast<unsigned long>(pid));
        std::snprintf(relExc, sizeof(relExc), "wavs/%s-run%lu-exclude-pid%lu.wav",
                      tok.c_str(), static_cast<unsigned long>(runIndex), static_cast<unsigned long>(pid));
        rec.incWavRelPath = relInc;
        rec.excWavRelPath = relExc;
        wavIncFull = bundle->bundleDir + L"\\" + utf8ToUtf16(relInc);
        wavExcFull = bundle->bundleDir + L"\\" + utf8ToUtf16(relExc);
        std::replace(wavIncFull.begin(), wavIncFull.end(), L'/', L'\\');
        std::replace(wavExcFull.begin(), wavExcFull.end(), L'/', L'\\');
    } else {
        char relInc[256];
        char relExc[256];
        std::snprintf(relInc, sizeof(relInc), "%s-include-pid%lu.wav",
                      legacyPrefix.c_str(), static_cast<unsigned long>(pid));
        std::snprintf(relExc, sizeof(relExc), "%s-exclude-pid%lu.wav",
                      legacyPrefix.c_str(), static_cast<unsigned long>(pid));
        rec.incWavRelPath = relInc;
        rec.excWavRelPath = relExc;
        wavIncFull = utf8ToUtf16(relInc);
        wavExcFull = utf8ToUtf16(relExc);
    }

    logPrintf("\n--- RUN 1 of 2: INCLUDE_TARGET_PROCESS_TREE (%d s) ---\n", seconds);
    rec.inc = runCapture(pid, PLM_INCLUDE_TARGET_PROCESS_TREE, seconds,
                         wavIncFull, rec.incWavRelPath, &rec.incLadder);
    rec.incLastHrName       = hrName(rec.inc.lastHr);
    rec.incCaptureErrorName = hrName(rec.inc.captureError);

    logPrintf("\n--- RUN 2 of 2: EXCLUDE_TARGET_PROCESS_TREE (%d s) — positive control ---\n", seconds);
    rec.exc = runCapture(pid, PLM_EXCLUDE_TARGET_PROCESS_TREE, seconds,
                         wavExcFull, rec.excWavRelPath, &rec.excLadder);
    rec.excLastHrName       = hrName(rec.exc.lastHr);
    rec.excCaptureErrorName = hrName(rec.exc.captureError);

    rec.incOutcome  = classify(rec.inc);
    rec.excOutcome  = classify(rec.exc);
    rec.pairVerdict = classifyPair(rec.incOutcome, rec.excOutcome);

    summarisePass("include target process tree", rec.inc);
    summarisePass("exclude target process tree (control)", rec.exc);
    summarisePair(rec.pairVerdict, rec.inc, rec.exc, build);
    return rec;
}

// ---------------------------------------------------------------------------
// Guided interactive --matrix mode
// ---------------------------------------------------------------------------

struct MatrixSlot {
    const char* id;
    const char* prompt;
};

static const MatrixSlot kCanonicalSlots[] = {
    { "chrome",   "Chrome (e.g. a YouTube tab playing continuous audio)" },
    { "electron", "An Electron app (e.g. VS Code, Discord, Slack, or Concord playing audio)" },
    { "spotify",  "Spotify desktop (playing a track)" },
    { "vlc",      "VLC media player (playing a video or audio file)" },
    { "game_3d",  "A 3D game (in-game audio or menu music)" },
    { "java",     "A Java app (e.g. Minecraft or another JVM app playing audio)" },
};

static int runMatrixInteractive(const SessionMeta& meta,
                                BundleWriter* bundle,
                                DWORD build,
                                int seconds) {
    std::vector<AppRunRecord>      runs;
    std::vector<SlotSkippedRecord> skips;

    bundle->appendJsonl(formatSessionStartJsonl(meta));
    bundle->writeSummary(formatSummaryMarkdown(meta, runs, skips));

    consoleOnlyPrintf("\nOutput bundle directory:\n  %s\n",
                      utf16ToUtf8(bundle->bundleDir.c_str()).c_str());
    consoleOnlyPrintf("Results flush after EVERY app, so closing early keeps all completed runs.\n");
    consoleOnlyPrintf("Privacy: window titles are shown ONLY here and never written to disk.\n");

    auto runOneSlot = [&](const std::string& slotId, const std::string& description) -> bool {
        uint32_t runIndex = 1u;
        for (const AppRunRecord& prev : runs) {
            if (prev.slot == slotId && prev.runIndex >= runIndex) {
                runIndex = prev.runIndex + 1u;
            }
        }

        for (;;) {
            consoleOnlyPrintf("\n---------------------------------------------------------------------\n");
            consoleOnlyPrintf("NEXT SLOT: [%s] — %s\n", slotId.c_str(), description.c_str());
            consoleOnlyPrintf("---------------------------------------------------------------------\n");

            HWND  pickedHwnd = nullptr;
            DWORD pickedPid  = 0;

            for (;;) {
                std::vector<WindowEntry> wins = listVisibleWindows();
                consoleOnlyPrintf("\nVisible windows (titles shown live only, never logged):\n");
                for (size_t i = 0; i < wins.size(); ++i) {
                    consoleOnlyPrintf("  [%2llu] %-24s (pid %-6lu) | %s\n",
                                      static_cast<unsigned long long>(i + 1u),
                                      wins[i].image.c_str(),
                                      static_cast<unsigned long>(wins[i].pid),
                                      wins[i].title.c_str());
                }
                consoleOnlyPrintf("\nEnter window #, [R]efresh, [M]anual PID, [S]kip slot, or [Q]uit: ");
                std::string ans;
                if (!readPromptLine(&ans)) return false;
                if (ans.empty()) continue;

                if (ans.size() == 1u) {
                    char c = static_cast<char>(std::tolower(static_cast<unsigned char>(ans[0])));
                    if (c == 'r') continue;
                    if (c == 'q') return false;
                    if (c == 's') {
                        consoleOnlyPrintf("  Optional skip reason (e.g. 'not installed', Enter to skip): ");
                        std::string reason;
                        readPromptLine(&reason);
                        SlotSkippedRecord sk;
                        sk.slot         = slotId;
                        sk.timestampUtc = utcIsoNow();
                        sk.reason       = reason.empty() ? "operator_skipped" : reason;
                        skips.push_back(sk);
                        bundle->appendJsonl(formatSlotSkippedJsonl(sk));
                        bundle->writeSummary(formatSummaryMarkdown(meta, runs, skips));
                        logPrintf("Slot [%s] skipped.\n", slotId.c_str());
                        return true;
                    }
                    if (c == 'm') {
                        consoleOnlyPrintf("  Enter target PID (decimal): ");
                        std::string pidStr;
                        if (!readPromptLine(&pidStr)) return false;
                        unsigned long parsedPid = 0;
                        if (!parseStrictUint(pidStr, &parsedPid) || parsedPid == 0u) {
                            consoleOnlyPrintf("  Invalid PID.\n");
                            continue;
                        }
                        pickedHwnd = nullptr;
                        pickedPid  = static_cast<DWORD>(parsedPid);
                        break;
                    }
                }

                unsigned long choice = 0;
                if (!parseStrictUint(ans, &choice) || choice < 1u || choice > wins.size()) {
                    consoleOnlyPrintf("  Invalid selection. Choose 1..%llu, r, m, s, or q.\n",
                                      static_cast<unsigned long long>(wins.size()));
                    continue;
                }
                const WindowEntry& w = wins[choice - 1u];
                // Re-validate window/PID immediately to close window-to-PID TOCTOU.
                DWORD livePid = 0;
                if (!IsWindow(w.hwnd)) {
                    consoleOnlyPrintf("  That window closed before capture started; refreshing list.\n");
                    continue;
                }
                GetWindowThreadProcessId(w.hwnd, &livePid);
                if (livePid == 0 || livePid != w.pid) {
                    consoleOnlyPrintf("  That window's PID changed (%lu -> %lu); refreshing list.\n",
                                      static_cast<unsigned long>(w.pid),
                                      static_cast<unsigned long>(livePid));
                    continue;
                }
                pickedHwnd = w.hwnd;
                pickedPid  = livePid;
                break;
            }

            consoleOnlyPrintf("\nMake sure the target app is playing continuous audio, then press Enter to capture (%ds include + %ds exclude)...",
                              seconds, seconds);
            std::string go;
            if (!readPromptLine(&go)) return false;

            if (pickedHwnd != nullptr) {
                DWORD livePid = 0;
                if (!IsWindow(pickedHwnd)) {
                    consoleOnlyPrintf("  That window closed while waiting to start; re-picking.\n");
                    continue;
                }
                GetWindowThreadProcessId(pickedHwnd, &livePid);
                if (livePid == 0 || livePid != pickedPid) {
                    consoleOnlyPrintf("  That window's PID changed (%lu -> %lu) while waiting; re-picking.\n",
                                      static_cast<unsigned long>(pickedPid),
                                      static_cast<unsigned long>(livePid));
                    continue;
                }
            }

            AppRunRecord rec = executeTargetRun(slotId, runIndex, pickedHwnd, pickedPid,
                                                seconds, build, bundle, "");

            std::wstring incFull = rec.inc.wavWritten
                ? (bundle->bundleDir + L"\\" + utf8ToUtf16(rec.incWavRelPath)) : std::wstring();
            std::wstring excFull = rec.exc.wavWritten
                ? (bundle->bundleDir + L"\\" + utf8ToUtf16(rec.excWavRelPath)) : std::wstring();
            std::replace(incFull.begin(), incFull.end(), L'/', L'\\');
            std::replace(excFull.begin(), excFull.end(), L'/', L'\\');

            rec.operatorCheck = runOperatorCheck(rec.pairVerdict, rec.exc, incFull, excFull);
            runs.push_back(rec);
            bundle->appendJsonl(formatAppRunJsonl(rec));
            bundle->writeSummary(formatSummaryMarkdown(meta, runs, skips));

            char next = promptChoice("\n[N]ext slot (default) / [T]ry this slot again / [Q]uit:", "ntq", 'n');
            if (next == 't') {
                ++runIndex;
                continue;
            }
            if (next == 'q') return false;
            return true;
        }
    };

    bool keepGoing = true;
    for (size_t i = 0; i < ARRAYSIZE(kCanonicalSlots) && keepGoing; ++i) {
        keepGoing = runOneSlot(kCanonicalSlots[i].id, kCanonicalSlots[i].prompt);
    }

    while (keepGoing) {
        char more = promptChoice("\nAll canonical slots visited. [F]inish (default) or [A]dd custom/follow-up run?",
                                 "fa", 'f');
        if (more != 'a') break;
        consoleOnlyPrintf("  Enter short label for this run (e.g. 'chrome-helper', 'game-pid'): ");
        std::string label;
        if (!readPromptLine(&label)) break;
        std::string clean = sanitizeFileToken(label);
        keepGoing = runOneSlot(clean, "Custom / follow-up run");
    }

    bundle->appendJsonl(formatSessionEndJsonl(meta, runs.size(), skips.size(), utcIsoNow()));
    bundle->writeSummary(formatSummaryMarkdown(meta, runs, skips));

    consoleOnlyPrintf("\n=====================================================================\n");
    consoleOnlyPrintf("DONE — %llu measured run(s), %llu skipped slot(s)\n",
                      static_cast<unsigned long long>(runs.size()),
                      static_cast<unsigned long long>(skips.size()));
    consoleOnlyPrintf("Bundle folder:\n  %s\n", utf16ToUtf8(bundle->bundleDir.c_str()).c_str());
    consoleOnlyPrintf("Copy these 3 files back to macOS for intake:\n");
    consoleOnlyPrintf("  - results.jsonl\n  - summary.md\n  - s2probe.log\n");
    consoleOnlyPrintf("=====================================================================\n");
    return 0;
}

// ---------------------------------------------------------------------------
// Usage & main
// ---------------------------------------------------------------------------

static void usage() {
    consoleOnlyPrintf(
      "S2 Windows Application Loopback probe (ADR-0043)\n"
      "\n"
      "  s2probe                          (or double-click s2probe.exe)\n"
      "  s2probe --matrix [--seconds N] [--out-dir DIR]\n"
      "        Guided 6-app hardware matrix with numbered window picker.\n"
      "        Writes self-contained intake bundle under s2-results\\s2-<build>-<timestamp>\\.\n"
      "\n"
      "  s2probe --list\n"
      "        Enumerate visible top-level windows: HWND, PID, image, title.\n"
      "\n"
      "  s2probe --hwnd <0xHANDLE|decimal> [--seconds N] [--out PREFIX] [--out-dir DIR] [--slot NAME]\n"
      "  s2probe --pid  <PID>              [--seconds N] [--out PREFIX] [--out-dir DIR] [--slot NAME]\n"
      "        Run a single non-interactive INCLUDE + EXCLUDE capture pair.\n"
      "        Pass --out-dir DIR to write a full JSONL/summary/log/wavs bundle.\n"
      "\n"
      "  Defaults: --seconds 8, --out s2\n");
}

int main() {
    SetConsoleOutputCP(CP_UTF8);
    SetConsoleCP(CP_UTF8);

    int argc = 0;
    LPWSTR* argvW = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (argvW == nullptr) {
        consoleOnlyPrintf("FATAL: CommandLineToArgvW failed.\n");
        return 1;
    }

    bool         matrixMode = (argc <= 1);
    bool         listMode   = false;
    bool         helpMode   = false;
    HWND         hwnd       = nullptr;
    DWORD        pid        = 0;
    int          seconds    = 8;
    std::string  prefix     = "s2";
    std::string  slotName   = "single";
    std::wstring outDirW;

    for (int i = 1; i < argc; ++i) {
        std::string arg = utf16ToUtf8(argvW[i]);
        if (arg == "--help" || arg == "-h") {
            helpMode = true;
        } else if (arg == "--matrix") {
            matrixMode = true;
        } else if (arg == "--list") {
            listMode = true;
        } else if (arg == "--hwnd" && i + 1 < argc) {
            std::string v = utf16ToUtf8(argvW[++i]);
            hwnd = reinterpret_cast<HWND>(static_cast<uintptr_t>(_strtoui64(v.c_str(), nullptr, 0)));
        } else if (arg == "--pid" && i + 1 < argc) {
            std::string v = utf16ToUtf8(argvW[++i]);
            pid = static_cast<DWORD>(std::strtoul(v.c_str(), nullptr, 0));
        } else if (arg == "--seconds" && i + 1 < argc) {
            std::string v = utf16ToUtf8(argvW[++i]);
            seconds = std::atoi(v.c_str());
            if (seconds < 1)  seconds = 1;
            if (seconds > 60) seconds = 60;
        } else if (arg == "--out" && i + 1 < argc) {
            prefix = utf16ToUtf8(argvW[++i]);
        } else if (arg == "--out-dir" && i + 1 < argc) {
            outDirW = argvW[++i];
        } else if (arg == "--slot" && i + 1 < argc) {
            slotName = sanitizeFileToken(utf16ToUtf8(argvW[++i]));
        } else {
            consoleOnlyPrintf("unrecognised argument: %s\n\n", arg.c_str());
            usage();
            LocalFree(argvW);
            return 2;
        }
    }
    LocalFree(argvW);

    if (helpMode) {
        usage();
        return 0;
    }

    DWORD osMajor = 0, osMinor = 0, osBuild = 0;
    queryOsVersion(&osMajor, &osMinor, &osBuild);

    // MTA required so ActivateAudioInterfaceAsync completion delivers cleanly.
    HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (FAILED(hr)) {
        reportHr("CoInitializeEx(MTA)", hr);
        pauseIfInteractive(matrixMode);
        return 1;
    }

    if (listMode) {
        consoleOnlyPrintf("OS build: %lu.%lu.%lu\n\nVisible top-level windows:\n",
                          static_cast<unsigned long>(osMajor),
                          static_cast<unsigned long>(osMinor),
                          static_cast<unsigned long>(osBuild));
        std::vector<WindowEntry> wins = listVisibleWindows();
        for (const WindowEntry& w : wins) {
            consoleOnlyPrintf("  hwnd=0x%p  pid=%-7lu  %s  |  %s\n",
                              reinterpret_cast<void*>(w.hwnd),
                              static_cast<unsigned long>(w.pid),
                              w.image.c_str(),
                              w.title.c_str());
        }
        CoUninitialize();
        return 0;
    }

    if (matrixMode) {
        BundleWriter bundle;
        if (!bundle.open(outDirW, osBuild)) {
            CoUninitialize();
            pauseIfInteractive(true);
            return 1;
        }
        logPrintf("=====================================================================\n");
        logPrintf("S2 probe — Windows Application Loopback (ADR-0043 risks 2 and 3)\n");
        logPrintf("=====================================================================\n");
        logOsVersion(osMajor, osMinor, osBuild);

        SessionMeta meta;
        meta.schemaVersion  = 1;
        meta.osMajor        = static_cast<uint32_t>(osMajor);
        meta.osMinor        = static_cast<uint32_t>(osMinor);
        meta.osBuild        = static_cast<uint32_t>(osBuild);
        meta.arch           = "x64";
        meta.mode           = "matrix";
        meta.startedUtc     = utcIsoNow();
        meta.defaultSeconds = seconds;
        meta.bundleName     = bundle.bundleName;

        int rc = runMatrixInteractive(meta, &bundle, osBuild, seconds);
        bundle.close();
        CoUninitialize();
        pauseIfInteractive(true);
        return rc;
    }

    // Single non-interactive run (--hwnd or --pid)
    if (hwnd != nullptr) {
        if (!IsWindow(hwnd)) {
            consoleOnlyPrintf("\nHWND 0x%p is not a live window. Re-run --list.\n",
                              reinterpret_cast<void*>(hwnd));
            CoUninitialize();
            return 1;
        }
        DWORD owner = 0;
        GetWindowThreadProcessId(hwnd, &owner);
        if (owner == 0) {
            consoleOnlyPrintf("\nHWND 0x%p closed before PID could be resolved. Re-run --list.\n",
                              reinterpret_cast<void*>(hwnd));
            CoUninitialize();
            return 1;
        }
        pid = owner;
    } else if (pid == 0) {
        consoleOnlyPrintf("\nGive --hwnd, --pid, --list, or --matrix.\n");
        CoUninitialize();
        return 2;
    }

    BundleWriter bundle;
    const bool useBundle = !outDirW.empty();
    if (useBundle && !bundle.open(outDirW, osBuild)) {
        CoUninitialize();
        return 1;
    }

    logPrintf("=====================================================================\n");
    logPrintf("S2 probe — Windows Application Loopback (ADR-0043 risks 2 and 3)\n");
    logPrintf("=====================================================================\n");
    logOsVersion(osMajor, osMinor, osBuild);

    SessionMeta meta;
    meta.schemaVersion  = 1;
    meta.osMajor        = static_cast<uint32_t>(osMajor);
    meta.osMinor        = static_cast<uint32_t>(osMinor);
    meta.osBuild        = static_cast<uint32_t>(osBuild);
    meta.arch           = "x64";
    meta.mode           = "single";
    meta.startedUtc     = utcIsoNow();
    meta.defaultSeconds = seconds;
    meta.bundleName     = useBundle ? bundle.bundleName : std::string("single-cli");

    if (useBundle) {
        bundle.appendJsonl(formatSessionStartJsonl(meta));
    }

    AppRunRecord rec = executeTargetRun(slotName, 1u, hwnd, pid, seconds, osBuild,
                                        useBundle ? &bundle : nullptr, prefix);

    if (useBundle) {
        std::vector<AppRunRecord> runs = { rec };
        std::vector<SlotSkippedRecord> skips;
        bundle.appendJsonl(formatAppRunJsonl(rec));
        bundle.appendJsonl(formatSessionEndJsonl(meta, 1u, 0u, utcIsoNow()));
        bundle.writeSummary(formatSummaryMarkdown(meta, runs, skips));
        consoleOnlyPrintf("\nBundle written to:\n  %s\n", utf16ToUtf8(bundle.bundleDir.c_str()).c_str());
        bundle.close();
    }

    CoUninitialize();
    pauseIfInteractive(false);
    return 0;
}
