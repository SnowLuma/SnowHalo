#include "WebContentsHook.h"
#include "../Common/ProxyConfig.h"
#include <filesystem>
#include <fstream>
#include <string>

namespace fs = std::filesystem;

namespace SnowHalo::WebContentsHook {
namespace {

struct RuntimeApi {
    using Current = void* (*)();
    using GetContext = void* (*)(void*, void**);
    using NewString = void* (*)(void**, void*, const char*, int, int);
    using Compile = void* (*)(void**, void*, void*, void*);
    using Run = void* (*)(void*, void**, void*);
    using Construct = void (*)(void*, void*);
    using Destruct = void (*)(void*);
    using DefaultLoop = void* (*)();
    using HandleSize = std::size_t (*)(int);
    using AsyncInit = int (*)(void*, void*, void (*)(void*));
    using AsyncSend = int (*)(void*);
    using Close = void (*)(void*, void (*)(void*));

    Current current{};
    GetContext context{};
    NewString new_string{};
    Compile compile{};
    Run run{};
    Construct scope_ctor{};
    Destruct scope_dtor{};
    Construct catch_ctor{};
    Destruct catch_dtor{};
    DefaultLoop loop{};
    HandleSize handle_size{};
    AsyncInit async_init{};
    AsyncSend async_send{};
    Close close{};

    bool Load(HMODULE mod) {
        if (!mod) return false;
        auto get = [mod](auto& fn, const char* name) {
            fn = reinterpret_cast<std::decay_t<decltype(fn)>>(GetProcAddress(mod, name));
            return fn != nullptr;
        };
        return get(current, "?GetCurrent@Isolate@v8@@SAPEAV12@XZ")
            && get(context, "?GetCurrentContext@Isolate@v8@@QEAA?AV?$Local@VContext@v8@@@2@XZ")
            && get(new_string, "?NewFromUtf8@String@v8@@SA?AV?$MaybeLocal@VString@v8@@@2@PEAVIsolate@2@PEBDW4NewStringType@2@H@Z")
            && get(compile, "?Compile@Script@v8@@SA?AV?$MaybeLocal@VScript@v8@@@2@V?$Local@VContext@v8@@@2@V?$Local@VString@v8@@@2@PEAVScriptOrigin@2@@Z")
            && get(run, "?Run@Script@v8@@QEAA?AV?$MaybeLocal@VValue@v8@@@2@V?$Local@VContext@v8@@@2@@Z")
            && get(scope_ctor, "??0HandleScope@v8@@QEAA@PEAVIsolate@1@@Z")
            && get(scope_dtor, "??1HandleScope@v8@@QEAA@XZ")
            && get(catch_ctor, "??0TryCatch@v8@@QEAA@PEAVIsolate@1@@Z")
            && get(catch_dtor, "??1TryCatch@v8@@QEAA@XZ")
            && get(loop, "uv_default_loop")
            && get(handle_size, "uv_handle_size")
            && get(async_init, "uv_async_init")
            && get(async_send, "uv_async_send")
            && get(close, "uv_close");
    }
};

constexpr UINT_PTR TimerId = 0x53485743; // "SHWC"
constexpr UINT MsgWebContentsWired = WM_APP + 1;
RuntimeApi g_api;
bool g_apiLoaded = false;
bool g_installed = false;
HWND g_targetWindow = nullptr;
HWND g_notifySink = nullptr;
volatile LONG g_timerPending = 0;
volatile LONG g_markdownMenuEnabled = 1;
volatile LONG g_contextDisplayEnabled = 1;
volatile LONG g_hideVoiceButtons = 1;
volatile LONG g_chineseLocalization = 0;
volatile LONG g_syncPending = 0;

std::string JsonEscape(const std::string& input) {
    std::string out = "\"";
    out.reserve(input.size() + 8);
    for (unsigned char c : input) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default: out.push_back(static_cast<char>(c)); break;
        }
    }
    out.push_back('"');
    return out;
}

fs::path ResolveShellAssetsDir() {
    HMODULE self = nullptr;
    if (!GetModuleHandleExW(
            GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            reinterpret_cast<LPCWSTR>(&Install),
            &self) || !self) {
        return {};
    }
    wchar_t buf[MAX_PATH]{};
    DWORD len = GetModuleFileNameW(self, buf, ARRAYSIZE(buf));
    if (!len) return {};
    return fs::path(std::wstring(buf, len)).parent_path() / L"resources" / L"shell";
}

bool LoadExternalHookScript(std::string& outScript) {
    fs::path assetsDir = ResolveShellAssetsDir();
    if (assetsDir.empty()) return false;
    fs::path mainHookPath = assetsDir / L"main-hook.js";
    std::ifstream in(mainHookPath, std::ios::binary);
    if (!in) return false;
    std::string body((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    if (body.empty()) return false;
    outScript = "globalThis.__snowhaloAssetsDir = " + JsonEscape(SnowHalo::WideToUtf8(assetsDir.wstring())) + ";\n" + body;
    return true;
}

void OnClosed(void* handle) {
    HeapFree(GetProcessHeap(), 0, handle);
}

void OnUvAsync(void* handle) {
    bool syncOnly = InterlockedExchange(&g_syncPending, 0) != 0;
    bool mdEnabled = InterlockedCompareExchange(&g_markdownMenuEnabled, 0, 0) != 0;
    bool ctxEnabled = InterlockedCompareExchange(&g_contextDisplayEnabled, 0, 0) != 0;
    bool hideVoice = InterlockedCompareExchange(&g_hideVoiceButtons, 0, 0) != 0;
    bool zhEnabled = InterlockedCompareExchange(&g_chineseLocalization, 0, 0) != 0;

    std::string script;
    if (syncOnly) {
        script = std::string("(() => { globalThis.__snowhaloMarkdownMenu = ") + (mdEnabled ? "true" : "false") +
            "; globalThis.__snowhaloContextDisplay = " + (ctxEnabled ? "true" : "false") +
            "; globalThis.__snowhaloHideVoice = " + (hideVoice ? "true" : "false") +
            "; globalThis.__snowhaloChineseLocalization = " + (zhEnabled ? "true" : "false") +
            "; if (globalThis.__snowhaloPushState) globalThis.__snowhaloPushState();" +
            " if (globalThis.__snowhaloSyncLocalization) globalThis.__snowhaloSyncLocalization();" +
            " if (globalThis.__snowhaloApplyProxy) globalThis.__snowhaloApplyProxy(); })();";
    } else if (!LoadExternalHookScript(script)) {
        g_api.close(handle, OnClosed);
        return;
    }

    void* isolate = g_api.current();
    bool ran = false;
    if (isolate && !script.empty()) {
        alignas(16) unsigned char scope[256]{};
        alignas(16) unsigned char catcher[256]{};
        g_api.scope_ctor(scope, isolate);
        g_api.catch_ctor(catcher, isolate);
        void* ctx = nullptr;
        void* str = nullptr;
        void* compiled = nullptr;
        void* result = nullptr;
        g_api.context(isolate, &ctx);
        if (ctx) {
            g_api.new_string(&str, isolate, script.c_str(), 0, static_cast<int>(script.size()));
            if (str) g_api.compile(&compiled, ctx, str, nullptr);
            if (compiled) {
                g_api.run(compiled, &result, ctx);
                ran = true;
            }
        }
        g_api.catch_dtor(catcher);
        g_api.scope_dtor(scope);
    }
    if (!syncOnly && ran && g_notifySink) {
        PostMessageW(g_notifySink, MsgWebContentsWired, 0, 0);
    }
    g_api.close(handle, OnClosed);
}

void EnqueueUvWork(bool syncOnly) {
    if (!g_apiLoaded) return;
    void* uvLoop = g_api.loop();
    if (!uvLoop) return;
    void* handle = HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, g_api.handle_size(1));
    if (!handle) return;
    if (syncOnly) InterlockedExchange(&g_syncPending, 1);
    if (g_api.async_init(uvLoop, handle, OnUvAsync) != 0) {
        HeapFree(GetProcessHeap(), 0, handle);
        return;
    }
    if (g_api.async_send(handle) != 0) {
        g_api.close(handle, OnClosed);
    }
}

void CALLBACK OnUiThread(HWND window, UINT, UINT_PTR timer, DWORD) {
    if (InterlockedCompareExchange(&g_timerPending, 0, 1) != 1) return;
    KillTimer(window, timer);

    if (!g_apiLoaded) {
        g_apiLoaded = g_api.Load(GetModuleHandleW(nullptr));
    }
    EnqueueUvWork(false);
}

} // namespace

void SyncConfig(bool markdownMenuEnabled, bool contextDisplayEnabled, bool hideVoiceButtons, bool chineseLocalization) {
    InterlockedExchange(&g_markdownMenuEnabled, markdownMenuEnabled ? 1 : 0);
    InterlockedExchange(&g_contextDisplayEnabled, contextDisplayEnabled ? 1 : 0);
    InterlockedExchange(&g_hideVoiceButtons, hideVoiceButtons ? 1 : 0);
    InterlockedExchange(&g_chineseLocalization, chineseLocalization ? 1 : 0);
    EnqueueUvWork(true);
}

void Install(HWND mainWindow, HWND notifySink) {
    if (!mainWindow || !IsWindow(mainWindow)) return;
    if (notifySink) g_notifySink = notifySink;
    if (g_installed && g_targetWindow == mainWindow) return;
    g_targetWindow = mainWindow;
    g_installed = true;
    InterlockedExchange(&g_timerPending, 1);
    SetTimer(mainWindow, TimerId, 60, OnUiThread);
}

void Reset() {
    if (g_targetWindow && IsWindow(g_targetWindow)) {
        KillTimer(g_targetWindow, TimerId);
    }
    InterlockedExchange(&g_timerPending, 0);
    g_targetWindow = nullptr;
    g_notifySink = nullptr;
    g_installed = false;
}

} // namespace SnowHalo::WebContentsHook
