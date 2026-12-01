#include "InAppOverlay.h"
#include "../Common/ProxyLogger.h"
#include <cstdio>
#include <mutex>
#include <string>

namespace SnowHalo {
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

constexpr UINT_PTR TimerId = 0x53484F56; // "SHOV"
std::mutex g_mutex;
RuntimeApi g_api;
bool g_apiLoaded = false;
std::string g_pendingScript;
std::string g_lastKey;
HWND g_targetWindow = nullptr;
volatile LONG g_timerPending = 0;

std::string JsonEscape(const std::string& s) {
    std::string out = "\"";
    for (unsigned char c : s) {
        switch (c) {
        case '"': out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\b': out += "\\b"; break;
        case '\f': out += "\\f"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
            if (c < 0x20) {
                char buf[8];
                std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                out += buf;
            } else {
                out.push_back(static_cast<char>(c));
            }
        }
    }
    out.push_back('"');
    return out;
}

std::string BuildConfigJson(const ProxyConfig& cfg) {
    std::string proxyLabel = cfg.enabled
        ? (ToLowerAscii(cfg.type) == "http" ? "HTTP " : "SOCKS5 ") + cfg.host + ":" + std::to_string(cfg.port)
        : "直连模式";
    return std::string("{") +
        "\"enabled\":" + (cfg.overlayEnabled ? "true" : "false") + "," +
        "\"position\":" + JsonEscape(cfg.overlayPosition.empty() ? "top-right" : cfg.overlayPosition) + "," +
        "\"proxyEnabled\":" + (cfg.enabled ? "true" : "false") + "," +
        "\"proxyLabel\":" + JsonEscape(proxyLabel) + "," +
        "\"accountEmail\":" + JsonEscape(cfg.accountEmail) + "," +
        "\"unrestrictedSandbox\":" + (cfg.unrestrictedSandbox ? "true" : "false") +
        "}";
}

std::string BuildScript(const ProxyConfig& cfg) {
    std::string cfgJson = BuildConfigJson(cfg);
    return std::string(R"JS((() => {
  try {
    const nodeRequire = process.getBuiltinModule('module').createRequire(process.execPath);
    const { app, BrowserWindow, shell } = nodeRequire('electron');
    globalThis.__snowhaloState = )JS") + cfgJson + R"JS(;

    const applyToWindow = (win) => {
      if (!win || win.isDestroyed()) return;
      const stateJson = JSON.stringify(globalThis.__snowhaloState);
      const pageJs = `(() => {
        const cfg = ${stateJson};
        const rootId = 'snowhalo-hud-root';
        if (!window.__snowhaloCtxWired) {
          window.__snowhaloCtxWired = true;
          const menuId = 'snowhalo-ctx-menu';
          const closeMenu = () => { const m = document.getElementById(menuId); if (m) m.remove(); };
          const extractPath = (target) => {
            const a = target?.closest?.('a[href]');
            if (a) {
              const href = a.getAttribute('href') || '';
              if (/^file:\/\//i.test(href)) {
                let p = decodeURIComponent(href.replace(/^file:\/+/i, '')).split(/[?#]/)[0];
                if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
                return p.replace(/\//g, '\\');
              }
            }
            const sel = (window.getSelection?.()?.toString() || '').trim();
            const cand = sel || (target?.closest?.('code, a, span, p, li, td')?.textContent || '').trim();
            const m = cand.match(/^([A-Za-z]:[\\\/][^<>:"|?*\r\n]+|\\\\[^\\\/]+[\\\/][^<>:"|?*\r\n]+)/);
            if (!m) return '';
            let p = m[1].trim().replace(/[),.;:'"]+$/, '');
            p = p.replace(/#L\d+(?:-L?\d+)?$/i, '').replace(/:\d+(?::\d+)?$/, '');
            return p.replace(/\//g, '\\');
          };
          document.addEventListener('click', closeMenu, true);
          document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); }, true);
          document.addEventListener('contextmenu', (e) => {
            closeMenu();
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
        }

        let root = document.getElementById(rootId);
        if (!cfg.enabled) { if (root) root.remove(); return; }

        const mount = () => {
          const parent = document.body || document.documentElement;
          if (!parent) return;
          root = document.getElementById(rootId);
          if (!root) {
            root = document.createElement('div');
            root.id = rootId;
            root.innerHTML = '<button type="button" id="snowhalo-hud-pill"></button><div id="snowhalo-hud-pop" hidden></div>';
            parent.appendChild(root);
          }

          const pos = cfg.position === 'top-left'
            ? { top: '8px', left: '84px', right: 'auto', bottom: 'auto' }
            : cfg.position === 'bottom-right'
              ? { bottom: '32px', right: '16px', top: 'auto', left: 'auto' }
              : { top: '7px', right: '152px', left: 'auto', bottom: 'auto' };

          Object.assign(root.style, {
            position: 'fixed',
            zIndex: '999999',
            fontFamily: '"Segoe UI Variable Text", "Microsoft YaHei UI", system-ui, sans-serif',
            fontSize: '11.5px',
            userSelect: 'none',
            pointerEvents: 'auto',
            WebkitAppRegion: 'no-drag',
            ...pos
          });

          const pill = document.getElementById('snowhalo-hud-pill');
          const pop = document.getElementById('snowhalo-hud-pop');
          if (!pill || !pop) return;

          Object.assign(pill.style, {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            height: '24px',
            padding: '0 10px',
            borderRadius: '999px',
            border: '1px solid rgba(148, 163, 184, 0.28)',
            background: 'rgba(18, 25, 32, 0.72)',
            backdropFilter: 'blur(12px)',
            color: '#e6f1f5',
            cursor: 'pointer',
            lineHeight: '1',
            boxShadow: '0 2px 10px rgba(0, 0, 0, 0.18)',
            maxWidth: '380px',
            overflow: 'hidden',
            whiteSpace: 'nowrap'
          });

          const dotColor = cfg.proxyEnabled ? '#2dd4bf' : '#fbbf24';
          const acct = cfg.accountEmail ? cfg.accountEmail : '未绑定账号';
          const sbBadge = cfg.unrestrictedSandbox ? '<span style="padding:1px 6px;border-radius:4px;background:rgba(45,212,191,0.16);color:#5eead4;font-size:10.5px;">无限制</span>' : '';
          pill.innerHTML =
            '<span style="width:7px;height:7px;border-radius:50%;flex:none;background:' + dotColor + ';box-shadow:0 0 6px ' + dotColor + ';"></span>' +
            '<span style="font-weight:600;color:#ffffff;">' + cfg.proxyLabel.replace(/</g, '&lt;') + '</span>' +
            '<span style="opacity:.45;">·</span>' +
            '<span style="overflow:hidden;text-overflow:ellipsis;max-width:140px;opacity:.9;">' + acct.replace(/</g, '&lt;') + '</span>' +
            sbBadge;

          const popAnchor = cfg.position === 'bottom-right'
            ? { bottom: '32px', right: '0', top: 'auto', left: 'auto' }
            : cfg.position === 'top-left'
              ? { top: '30px', left: '0', right: 'auto', bottom: 'auto' }
              : { top: '30px', right: '0', left: 'auto', bottom: 'auto' };

          Object.assign(pop.style, {
            position: 'absolute',
            width: '264px',
            padding: '12px 14px',
            borderRadius: '10px',
            border: '1px solid rgba(148, 163, 184, 0.28)',
            background: 'rgba(18, 25, 32, 0.92)',
            backdropFilter: 'blur(16px)',
            color: '#e6f1f5',
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.34)',
            display: pop.hidden ? 'none' : 'grid',
            gap: '8px',
            ...popAnchor
          });

          pop.innerHTML =
            '<div style="display:flex;justify-content:space-between;align-items:center;">' +
              '<strong style="font-size:12.5px;color:#fff;">SnowHalo</strong>' +
              '<span style="font-size:11px;color:' + dotColor + ';">' + (cfg.proxyEnabled ? '代理中' : '直连') + '</span>' +
            '</div>' +
            '<div style="font-size:11.5px;color:#b8c7d1;display:grid;gap:4px;">' +
              '<div>代理：<span style="color:#fff;">' + cfg.proxyLabel.replace(/</g, '&lt;') + '</span></div>' +
              '<div>账号：<span style="color:#fff;">' + acct.replace(/</g, '&lt;') + '</span></div>' +
              '<div>沙盒：<span style="color:#fff;">' + (cfg.unrestrictedSandbox ? '无限制' : '默认') + '</span></div>' +
            '</div>' +
            '<div style="display:flex;gap:8px;padding-top:4px;">' +
              '<button type="button" id="snowhalo-open-mgr" style="flex:1;height:26px;border:0;border-radius:6px;background:#2b7a84;color:#fff;font-size:11.5px;cursor:pointer;">打开面板</button>' +
              '<button type="button" id="snowhalo-hide-pop" style="height:26px;padding:0 10px;border:1px solid rgba(148,163,184,0.28);border-radius:6px;background:transparent;color:#cbd5e1;font-size:11.5px;cursor:pointer;">收起</button>' +
            '</div>';

          if (!pill.__snowhaloWired) {
            pill.__snowhaloWired = true;
            pill.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const p = document.getElementById('snowhalo-hud-pop');
              if (p) { p.hidden = !p.hidden; p.style.display = p.hidden ? 'none' : 'grid'; }
            });
          }
          const openBtn = document.getElementById('snowhalo-open-mgr');
          if (openBtn) {
            openBtn.onclick = (ev) => {
              ev.stopPropagation();
              console.debug('__SNOWHALO_CMD__:open');
            };
          }
          const hideBtn = document.getElementById('snowhalo-hide-pop');
          if (hideBtn) {
            hideBtn.onclick = (ev) => {
              ev.stopPropagation();
              pop.hidden = true;
              pop.style.display = 'none';
            };
          }
        };

        window.__snowhaloMount = mount;
        mount();
        if (!window.__snowhaloObserver) {
          window.__snowhaloObserver = new MutationObserver(() => {
            if (!document.getElementById(rootId) && window.__snowhaloMount) window.__snowhaloMount();
          });
          window.__snowhaloObserver.observe(document.documentElement, { childList: true, subtree: true });
        }
      })()`;
      win.webContents.executeJavaScript(pageJs, true).catch(() => {});
    };

    const hookWindow = (win) => {
      if (!win || win.isDestroyed() || win.__snowhaloHooked) return;
      win.__snowhaloHooked = true;
      win.webContents.on('did-finish-load', () => applyToWindow(win));
      win.webContents.on('dom-ready', () => applyToWindow(win));
      win.webContents.on('console-message', (_event, _level, message) => {
        if (message === '__SNOWHALO_CMD__:open') {
          shell.openExternal('snowhalo://open').catch(() => {});
        } else if (typeof message === 'string' && message.startsWith('__SNOWHALO_REVEAL__:')) {
          try {
            const fs = process.getBuiltinModule('fs');
            const path = process.getBuiltinModule('path');
            let target = message.slice('__SNOWHALO_REVEAL__:'.length).trim();
            if (target) {
              if (fs.existsSync(target)) {
                const st = fs.statSync(target);
                if (st.isDirectory()) shell.openPath(target).catch(() => {});
                else shell.showItemInFolder(target);
              } else {
                const parent = path.dirname(target);
                if (fs.existsSync(parent)) shell.openPath(parent).catch(() => {});
              }
            }
          } catch (_) {}
        }
      });
    };

    BrowserWindow.getAllWindows().forEach((win) => {
      hookWindow(win);
      applyToWindow(win);
    });
    if (!globalThis.__snowhaloAppHooked) {
      globalThis.__snowhaloAppHooked = true;
      app.on('browser-window-created', (_, win) => hookWindow(win));
    }
  } catch (error) {
    try {
      const fs = process.getBuiltinModule('fs');
      fs.appendFileSync((process.env.SNOWHALO_DATA_DIR || process.env.LOCALAPPDATA + '\\SnowHalo') + '\\logs\\overlay.log',
        String(error && error.stack || error) + '\n');
    } catch (_) {}
  }
})();)JS";
}

void OnClosed(void* handle) {
    HeapFree(GetProcessHeap(), 0, handle);
}

void OnUvAsync(void* handle) {
    std::string scriptSource;
    {
        std::lock_guard lock(g_mutex);
        scriptSource = g_pendingScript;
    }
    void* isolate = g_api.current();
    if (isolate && !scriptSource.empty()) {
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
            g_api.new_string(&str, isolate, scriptSource.c_str(), 0, static_cast<int>(scriptSource.size()));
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
        g_apiLoaded = g_api.Load(GetModuleHandleW(nullptr)) || g_api.Load(GetModuleHandleW(L"chrome.dll"));
        if (g_apiLoaded) {
            ProxyLogger::Info("InAppOverlay loaded V8/libuv symbols successfully.");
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

void InAppOverlay::Apply(HWND mainWindow, const ProxyConfig& config) {
    if (!mainWindow || !IsWindow(mainWindow)) return;
    std::string key = BuildConfigJson(config);
    {
        std::lock_guard lock(g_mutex);
        if (g_targetWindow == mainWindow && g_lastKey == key) return;
        g_targetWindow = mainWindow;
        g_lastKey = key;
        g_pendingScript = BuildScript(config);
    }
    InterlockedExchange(&g_timerPending, 1);
    SetTimer(mainWindow, TimerId, 60, OnUiThread);
}

void InAppOverlay::Reset() {
    std::lock_guard lock(g_mutex);
    if (g_targetWindow && IsWindow(g_targetWindow)) {
        KillTimer(g_targetWindow, TimerId);
    }
    InterlockedExchange(&g_timerPending, 0);
    g_targetWindow = nullptr;
    g_lastKey.clear();
}

} // namespace SnowHalo
