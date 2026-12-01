#include "WebContentsHook.h"
#include "../Common/ProxyLogger.h"
#include <mutex>
#include <string>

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
std::mutex g_mutex;
RuntimeApi g_api;
bool g_apiLoaded = false;
bool g_installed = false;
HWND g_targetWindow = nullptr;
volatile LONG g_timerPending = 0;
volatile LONG g_markdownMenuEnabled = 1;
volatile LONG g_modeToggleOnly = 0;

// Hook all Antigravity WebContents (BaseWindow + WebContentsView) to add markdown file Explorer reveal.
const char* HookScript() {
    return R"JS((() => {
  try {
    if (globalThis.__snowhaloWebContentsWired) return;
    globalThis.__snowhaloWebContentsWired = true;
    const nodeRequire = process.getBuiltinModule('module').createRequire(process.execPath);
    const { app, shell, webContents } = nodeRequire('electron');
    const fs = process.getBuiltinModule('fs');
    const path = process.getBuiltinModule('path');

    const pageJs = `(() => {
      if (window.__snowhaloCtxWired) return;
      window.__snowhaloCtxWired = true;
      const menuId = 'snowhalo-ctx-menu';
      const closeMenu = () => { const m = document.getElementById(menuId); if (m) m.remove(); };
      const extractPath = (target) => {
        const a = target?.closest?.('a[href]');
        if (a) {
          const href = a.getAttribute('href') || '';
          if (/^file:\\/\\//i.test(href)) {
            let p = decodeURIComponent(href.replace(/^file:\\/+/i, '')).split(/[?#]/)[0];
            if (/^\\/[A-Za-z]:/.test(p)) p = p.slice(1);
            return p.replace(/\\//g, '\\\\');
          }
        }
        const sel = (window.getSelection?.()?.toString() || '').trim();
        const cand = sel || (target?.closest?.('code, a, span, p, li, td')?.textContent || '').trim();
        const m = cand.match(/^([A-Za-z]:[\\\\\\/][^<>:"|?*\\r\\n]+|\\\\\\\\[^\\\\\\/]+[\\\\\\/][^<>:"|?*\\r\\n]+)/);
        if (!m) return '';
        let p = m[1].trim().replace(/[),.;:'"]+$/, '');
        p = p.replace(/#L\\d+(?:-L?\\d+)?$/i, '').replace(/:\\d+(?::\\d+)?$/, '');
        return p.replace(/\\//g, '\\\\');
      };
      document.addEventListener('click', closeMenu, true);
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); }, true);
      document.addEventListener('contextmenu', (e) => {
        closeMenu();
        if (window.__snowhaloMarkdownMenu === false) return;
        const fsPath = extractPath(e.target);
        if (!fsPath) return;
        e.preventDefault();
        e.stopPropagation();
        const menu = document.createElement('div');
        menu.id = menuId;
        Object.assign(menu.style, {
          position: 'fixed',
          left: Math.min(e.clientX, window.innerWidth - 190) + 'px',
          top: Math.min(e.clientY, window.innerHeight - 80) + 'px',
          zIndex: '1000000',
          minWidth: '176px',
          padding: '4px',
          borderRadius: '8px',
          border: '1px solid rgba(148,163,184,0.28)',
          background: 'rgba(20, 27, 34, 0.94)',
          backdropFilter: 'blur(14px)',
          boxShadow: '0 8px 24px rgba(0,0,0,0.36)',
          display: 'grid',
          gap: '2px',
          fontFamily: '"Segoe UI Variable Text", "Microsoft YaHei UI", system-ui, sans-serif',
          fontSize: '12px'
        });
        const mkItem = (label, onClick) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = label;
          Object.assign(btn.style, {
            textAlign: 'left', padding: '6px 10px', border: '0', borderRadius: '5px',
            background: 'transparent', color: '#e6f1f5', cursor: 'pointer'
          });
          btn.onmouseenter = () => { btn.style.background = 'rgba(255,255,255,0.1)'; };
          btn.onmouseleave = () => { btn.style.background = 'transparent'; };
          btn.onclick = (ev) => { ev.stopPropagation(); closeMenu(); onClick(); };
          return btn;
        };
        menu.appendChild(mkItem('在资源管理器中打开', () => console.debug('__SNOWHALO_REVEAL__:' + fsPath)));
        menu.appendChild(mkItem('复制路径', () => navigator.clipboard?.writeText(fsPath).catch(() => {})));
        (document.body || document.documentElement).appendChild(menu);
      }, true);
    })()`;

    const attach = (wc) => {
      if (!wc || wc.isDestroyed() || wc.__snowhaloAttached) return;
      wc.__snowhaloAttached = true;
      const inject = () => {
        if (wc.isDestroyed()) return;
        const u = wc.getURL?.() || '';
        if (!u || u.startsWith('data:')) return;
        const flag = globalThis.__snowhaloMarkdownMenu !== false;
        wc.executeJavaScript(`window.__snowhaloMarkdownMenu=${flag};`, true).catch(() => {});
        wc.executeJavaScript(pageJs, true).catch(() => {});
      };
      wc.on('did-finish-load', inject);
      wc.on('dom-ready', inject);
      wc.on('console-message', (_ev, _level, msg) => {
        if (typeof msg !== 'string' || !msg.startsWith('__SNOWHALO_REVEAL__:')) return;
        const target = msg.slice('__SNOWHALO_REVEAL__:'.length).trim();
        if (!target) return;
        try {
          if (fs.existsSync(target)) {
            if (fs.statSync(target).isDirectory()) shell.openPath(target).catch(() => {});
            else shell.showItemInFolder(target);
          } else {
            const parent = path.dirname(target);
            if (fs.existsSync(parent)) shell.openPath(parent).catch(() => {});
          }
        } catch (_) {}
      });
      inject();
    };

    webContents.getAllWebContents().forEach(attach);
    app.on('web-contents-created', (_ev, wc) => attach(wc));
  } catch (error) {
    try {
      const fs = process.getBuiltinModule('fs');
      fs.appendFileSync((process.env.SNOWHALO_DATA_DIR || process.env.LOCALAPPDATA + '\\SnowHalo') + '\\logs\\webcontents.log',
        String(error && error.stack || error) + '\n');
    } catch (_) {}
  }
})();)JS";
}

void OnClosed(void* handle) {
    HeapFree(GetProcessHeap(), 0, handle);
}

void OnUvAsync(void* handle) {
    bool toggleOnly = InterlockedExchange(&g_modeToggleOnly, 0) != 0;
    bool mdEnabled = InterlockedCompareExchange(&g_markdownMenuEnabled, 0, 0) != 0;
    std::string toggleJs = std::string(
        "(() => { globalThis.__snowhaloMarkdownMenu = ") + (mdEnabled ? "true" : "false") +
        "; try { const { webContents } = process.getBuiltinModule('module').createRequire(process.execPath)('electron');"
        " webContents.getAllWebContents().forEach((wc) => { if (!wc.isDestroyed()) wc.executeJavaScript('window.__snowhaloMarkdownMenu=" +
        (mdEnabled ? "true" : "false") + ";', true).catch(() => {}); }); } catch (_) {} })();";
    const char* src = toggleOnly ? toggleJs.c_str() : HookScript();
    void* isolate = g_api.current();
    if (isolate && src) {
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
            g_api.new_string(&str, isolate, src, 0, static_cast<int>(strlen(src)));
            if (str) g_api.compile(&compiled, ctx, str, nullptr);
            if (compiled) g_api.run(compiled, &result, ctx);
        }
        g_api.catch_dtor(catcher);
        g_api.scope_dtor(scope);
    }
    g_api.close(handle, OnClosed);
}

void CALLBACK OnUiThread(HWND window, UINT, UINT_PTR timer, DWORD) {
    if (InterlockedCompareExchange(&g_timerPending, 0, 1) != 1) return;
    KillTimer(window, timer);

    if (!g_apiLoaded) {
        g_apiLoaded = g_api.Load(GetModuleHandleW(nullptr));
        if (g_apiLoaded) {
            ProxyLogger::Info("WebContentsHook loaded V8/libuv symbols from Antigravity.exe.");
        }
    }
    if (!g_apiLoaded) return;

    void* uvLoop = g_api.loop();
    if (!uvLoop) return;
    void* handle = HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, g_api.handle_size(1));
    if (!handle) return;
    if (g_api.async_init(uvLoop, handle, OnUvAsync) != 0) {
        HeapFree(GetProcessHeap(), 0, handle);
        return;
    }
    if (g_api.async_send(handle) != 0) {
        g_api.close(handle, OnClosed);
    }
}

} // namespace

void SetMarkdownMenuEnabled(bool enabled) {
    InterlockedExchange(&g_markdownMenuEnabled, enabled ? 1 : 0);
    if (!g_apiLoaded) return;
    void* uvLoop = g_api.loop();
    if (!uvLoop) return;
    void* handle = HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, g_api.handle_size(1));
    if (!handle) return;
    InterlockedExchange(&g_modeToggleOnly, 1);
    if (g_api.async_init(uvLoop, handle, OnUvAsync) != 0) {
        HeapFree(GetProcessHeap(), 0, handle);
        return;
    }
    if (g_api.async_send(handle) != 0) {
        g_api.close(handle, OnClosed);
    }
}

void Install(HWND mainWindow) {
    if (!mainWindow || !IsWindow(mainWindow)) return;
    {
        std::lock_guard lock(g_mutex);
        if (g_installed && g_targetWindow == mainWindow) return;
        g_targetWindow = mainWindow;
        g_installed = true;
    }
    InterlockedExchange(&g_timerPending, 1);
    SetTimer(mainWindow, TimerId, 60, OnUiThread);
}

void Reset() {
    std::lock_guard lock(g_mutex);
    if (g_targetWindow && IsWindow(g_targetWindow)) {
        KillTimer(g_targetWindow, TimerId);
    }
    InterlockedExchange(&g_timerPending, 0);
    g_targetWindow = nullptr;
    g_installed = false;
}

} // namespace SnowHalo::WebContentsHook
