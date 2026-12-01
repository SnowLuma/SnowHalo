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
volatile LONG g_contextDisplayEnabled = 1;
volatile LONG g_syncPending = 0;

// Hook all Antigravity WebContents: Markdown right-click reveal + native composer sandbox switcher & context circle.
const std::string& HookScript() {
    static const std::string script =
        std::string(R"JS((() => {
  try {
    if (globalThis.__snowhaloWebContentsWired) return;
    globalThis.__snowhaloWebContentsWired = true;
    const nodeRequire = process.getBuiltinModule('module').createRequire(process.execPath);
    const { app, shell, webContents } = nodeRequire('electron');
    const fs = process.getBuiltinModule('fs');
    const path = process.getBuiltinModule('path');
    const os = process.getBuiltinModule('os');

    const dataDir = process.env.SNOWHALO_DATA_DIR || path.join(process.env.LOCALAPPDATA || '', 'SnowHalo');
    const proxyConfigPath = process.env.SNOWHALO_CONFIG_PATH || path.join(dataDir, 'proxy-config.json');
    const geminiConfigPath = path.join(os.homedir(), '.gemini', 'config', 'config.json');
    const conversationsDir = path.join(os.homedir(), '.gemini', 'antigravity', 'conversations');
    const contextCachePath = path.join(dataDir, 'context-cache.json');

    const readJsonSafe = (p) => {
      try {
        if (p && fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
      } catch (_) {}
      return {};
    };

    const writeJsonSafe = (p, obj) => {
      try {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        const tmp = p + '.tmp.' + process.pid;
        fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
        fs.renameSync(tmp, p);
        return true;
      } catch (_) {
        return false;
      }
    };

    const readContextSizes = () => {
      try {
        if (!fs.existsSync(conversationsDir)) return {};
        const groups = {};
        for (const name of fs.readdirSync(conversationsDir)) {
          if (!/\.(db|pb)$/i.test(name)) continue;
          const full = path.join(conversationsDir, name);
          const id = name.replace(/\.(db|pb)$/i, '');
          const st = fs.statSync(full);
          const walPath = full + '-wal';
          const walSt = fs.existsSync(walPath) ? fs.statSync(walPath) : null;
          const bytes = st.size + (walSt ? walSt.size : 0);
          const prev = groups[id];
          if (!prev || bytes > prev.bytes) groups[id] = { bytes, path: full };
        }
        return groups;
      } catch (_) {
        return {};
      }
    };

    const readState = () => {
      const pcfg = readJsonSafe(proxyConfigPath);
      const gcfg = readJsonSafe(geminiConfigPath);
      const us = (gcfg && typeof gcfg.userSettings === 'object' && gcfg.userSettings) || {};
      const ext = (pcfg && typeof pcfg.extensions === 'object' && pcfg.extensions) || {};
      const unrestrictedProxy = pcfg.unrestricted_sandbox !== false;
      const enableTerminal = us.enableTerminalSandbox !== undefined ? !!us.enableTerminalSandbox : true;
      const preset = typeof us.permissionPreset === 'string' && us.permissionPreset
        ? us.permissionPreset
        : 'AGENT_PERMISSION_PRESET_DEFAULT';
      const effectiveLevel = (unrestrictedProxy && !enableTerminal && preset === 'AGENT_PERMISSION_PRESET_TURBO')
        ? 'SNOWHALO_UNRESTRICTED'
        : preset;
      const mdFlag = typeof globalThis.__snowhaloMarkdownMenu === 'boolean'
        ? globalThis.__snowhaloMarkdownMenu
        : ext.markdown_context_menu !== false;
      const ctxFlag = typeof globalThis.__snowhaloContextDisplay === 'boolean'
        ? globalThis.__snowhaloContextDisplay
        : ext.context_display !== false;
      return {
        effectiveLevel,
        unrestrictedProxy,
        enableTerminalSandbox: enableTerminal,
        permissionPreset: preset,
        markdownMenu: mdFlag,
        contextDisplay: ctxFlag,
        contextSizes: readContextSizes()
      };
    };

    const pushState = (targetWc) => {
      const payload = JSON.stringify(readState());
      const js = `window.__snowhaloSyncState && window.__snowhaloSyncState(${payload});`;
      const targets = targetWc ? [targetWc] : webContents.getAllWebContents();
      for (const wc of targets) {
        if (!wc || wc.isDestroyed()) continue;
        const u = wc.getURL?.() || '';
        if (!u || u.startsWith('data:')) continue;
        wc.executeJavaScript(js, true).catch(() => {});
      }
    };
    globalThis.__snowhaloPushState = pushState;

    const applySandboxPreset = (msg) => {
      const gcfg = readJsonSafe(geminiConfigPath);
      const us = (gcfg && typeof gcfg.userSettings === 'object' && gcfg.userSettings) || {};
      const isUnrestricted = msg.id === 'SNOWHALO_UNRESTRICTED';
      us.enableTerminalSandbox = !isUnrestricted && !!msg.terminalSandbox;
      us.sandboxEnabledAtV2Migration = us.enableTerminalSandbox;
      us.permissionPreset = isUnrestricted ? 'AGENT_PERMISSION_PRESET_TURBO' : msg.id;
      us.autoExecutionPolicy = msg.autoExec || 'CASCADE_COMMANDS_AUTO_EXECUTION_AUTO';
      us.artifactReviewMode = msg.review || 'ARTIFACT_REVIEW_MODE_AUTO';
      us.browserJsExecutionPolicy = msg.browserJs || 'BROWSER_JS_EXECUTION_POLICY_MODEL_DECIDES';
      gcfg.userSettings = us;
      writeJsonSafe(geminiConfigPath, gcfg);

      const pcfg = readJsonSafe(proxyConfigPath);
      pcfg.unrestricted_sandbox = isUnrestricted;
      writeJsonSafe(proxyConfigPath, pcfg);
      pushState();
    };

    const revealPath = (target) => {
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
    };

    const saveContextCache = (msg) => {
      if (!msg || !msg.cascadeId) return;
      try {
        const cache = readJsonSafe(contextCachePath);
        cache[msg.cascadeId] = {
          used: Number(msg.used || 0),
          max: Number(msg.max || 0),
          model: typeof msg.model === 'string' ? msg.model : '',
          title: typeof msg.title === 'string' ? msg.title : '',
          updatedAt: Date.now()
        };
        const entries = Object.entries(cache)
          .sort((a, b) => ((b[1] && b[1].updatedAt) || 0) - ((a[1] && a[1].updatedAt) || 0))
          .slice(0, 30);
        writeJsonSafe(contextCachePath, Object.fromEntries(entries));
      } catch (_) {}
    };
)JS") + std::string(R"JS(
    function snowhaloPageBootstrap() {
      if (window.__snowhaloPageWired) return;
      window.__snowhaloPageWired = true;

      const LEVELS = [
        {
          id: 'SNOWHALO_UNRESTRICTED',
          label: '无限制',
          desc: '直通桌面并关闭终端沙盒',
          terminalSandbox: false,
          autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER',
          review: 'ARTIFACT_REVIEW_MODE_TURBO',
          browserJs: 'BROWSER_JS_EXECUTION_POLICY_TURBO'
        },
        {
          id: 'AGENT_PERMISSION_PRESET_TURBO',
          label: 'Turbo',
          desc: '原生高权限预设',
          terminalSandbox: false,
          autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER',
          review: 'ARTIFACT_REVIEW_MODE_TURBO',
          browserJs: 'BROWSER_JS_EXECUTION_POLICY_TURBO'
        },
        {
          id: 'AGENT_PERMISSION_PRESET_AUTO',
          label: 'Auto',
          desc: '由模型自动判断',
          terminalSandbox: true,
          autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_AUTO',
          review: 'ARTIFACT_REVIEW_MODE_AUTO',
          browserJs: 'BROWSER_JS_EXECUTION_POLICY_MODEL_DECIDES'
        },
        {
          id: 'AGENT_PERMISSION_PRESET_DEFAULT',
          label: 'Default',
          desc: '原生默认沙盒隔离',
          terminalSandbox: true,
          autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX',
          review: 'ARTIFACT_REVIEW_MODE_AUTO',
          browserJs: 'BROWSER_JS_EXECUTION_POLICY_MODEL_DECIDES'
        },
        {
          id: 'AGENT_PERMISSION_PRESET_VETTED',
          label: 'Vetted',
          desc: '仅信任命令免确认',
          terminalSandbox: true,
          autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX',
          review: 'ARTIFACT_REVIEW_MODE_AUTO',
          browserJs: 'BROWSER_JS_EXECUTION_POLICY_ALWAYS_ASK'
        },
        {
          id: 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW',
          label: 'Request Review',
          desc: '命令与产物均需确认',
          terminalSandbox: false,
          autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_OFF',
          review: 'ARTIFACT_REVIEW_MODE_ALWAYS',
          browserJs: 'BROWSER_JS_EXECUTION_POLICY_ALWAYS_ASK'
        }
      ];

      const DEFAULT_MAX_CONTEXT = 512000;
      let shState = {
        effectiveLevel: 'SNOWHALO_UNRESTRICTED',
        markdownMenu: true,
        contextDisplay: true,
        contextSizes: {}
      };
      let csrfToken = '';
      let lastCascadeId = '';
      let activeModelName = '';
      let activeModelMax = DEFAULT_MAX_CONTEXT;
      const modelMaxByName = new Map();
      const usageByCascade = new Map();
      const cachedSentKey = new Map();
      let summaryByCascade = {};
      let openPopover = null; // { kind: 'sandbox' | 'ctx', anchor: Element, cascadeId: string }
      let pollTimer = null;
      let syncRaf = 0;

      const sendCmd = (obj) => {
        try { console.debug('__SNOWHALO_CMD__:' + JSON.stringify(obj)); } catch (_) {}
      };

      const readCsrf = () => {
        if (csrfToken) return csrfToken;
        try {
          const cfgTok = window.__APP_CONFIG__ && window.__APP_CONFIG__.csrfToken;
          if (cfgTok) { csrfToken = cfgTok; return csrfToken; }
          const lsTok = window.localStorage && window.localStorage.getItem('agy_session_csrf_token');
          if (lsTok) { csrfToken = lsTok; return csrfToken; }
        } catch (_) {}
        return '';
      };

      const readFiberCascadeId = (node) => {
        try {
          let curEl = node;
          for (let step = 0; curEl && step < 6; step++, curEl = curEl.parentElement) {
            const fk = Object.keys(curEl).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactProps$'));
            if (!fk) continue;
            let f = curEl[fk];
            for (let depth = 0; f && depth < 16; depth++, f = f.return) {
              const p = f.memoizedProps || f;
              if (p && typeof p === 'object') {
                const cand = p.cascadeId || p.conversationId || p.activeCascadeId;
                if (typeof cand === 'string' && cand && cand !== 'conversation') return cand;
              }
            }
          }
        } catch (_) {}
        return '';
      };

      const getPaneCascadeId = (el) => {
        const direct = el && el.closest && (
          el.closest('[data-quotable-pane-cascade-id]')?.getAttribute('data-quotable-pane-cascade-id') ||
          el.closest('[data-cascade-id]')?.getAttribute('data-cascade-id')
        );
        if (direct && direct !== 'conversation') return direct;

        const view = el && el.closest && el.closest('[data-testid="conversation-view"]');
        if (view) {
          const inner = view.querySelector('[data-quotable-pane-cascade-id], [data-cascade-id]');
          const innerCid = inner && (inner.getAttribute('data-quotable-pane-cascade-id') || inner.getAttribute('data-cascade-id'));
          if (innerCid && innerCid !== 'conversation') return innerCid;
        }

        const qs = new URLSearchParams(location.search).get('cascadeId') || '';
        if (qs && qs !== 'conversation') return qs;

        const hashMatch = (location.hash || '').match(/[?&#]cascadeId=([^&#]+)/);
        if (hashMatch && hashMatch[1] && hashMatch[1] !== 'conversation') return decodeURIComponent(hashMatch[1]);

        const fiberCid = readFiberCascadeId(el);
        if (fiberCid) return fiberCid;

        if (lastCascadeId && document.querySelectorAll('[data-sh-tools="1"]').length <= 1) return lastCascadeId;
        return '';
      };

      const collectVisibleCascadeIds = () => {
        const ids = new Set();
        document.querySelectorAll('[data-sh-tools="1"]').forEach((el) => {
          const cid = getPaneCascadeId(el);
          if (cid) ids.add(cid);
        });
        return [...ids];
      };

      const detectFooterModelLabel = (toolsEl) => {
        try {
          const footer = toolsEl && toolsEl.closest ? toolsEl.closest('.agy-composer-footer') : document.querySelector('.agy-composer-footer');
          if (!footer) return '';
          for (const btn of footer.querySelectorAll('button, [role="button"]')) {
            if (btn.closest('[data-sh-tools="1"]')) continue;
            const txt = (btn.textContent || '').trim();
            if (/Gemini|Claude|GPT/i.test(txt) && txt.length <= 48) return txt;
          }
        } catch (_) {}
        return '';
      };

      const resolveModelMax = (modelLabel) => {
        if (!modelLabel) return activeModelMax || DEFAULT_MAX_CONTEXT;
        if (modelMaxByName.has(modelLabel)) return modelMaxByName.get(modelLabel);
        const low = modelLabel.toLowerCase();
        for (const [k, v] of modelMaxByName.entries()) {
          if (low.includes(k.toLowerCase()) || k.toLowerCase().includes(low)) return v;
        }
        return activeModelMax || DEFAULT_MAX_CONTEXT;
      };

      const updateModelConfigs = (data) => {
        try {
          const cfgs = (data && data.clientModelConfigs) || (data && data.cascadeModelConfigData && data.cascadeModelConfigData.clientModelConfigs);
          if (Array.isArray(cfgs)) {
            for (const c of cfgs) {
              const label = c && (c.label || c.modelOrAlias?.model || '');
              const maxT = Number(c && (c.maxTokens || c.maxContextTokens || 0));
              if (label && maxT > 0) modelMaxByName.set(label, maxT);
            }
          }
          const def = data && (data.defaultOverrideModelConfig || data.cascadeModelConfigData?.defaultOverrideModelConfig);
          const defAlias = def && (def.modelOrAlias?.model || def.modelOrAlias?.alias || '');
          if (defAlias && modelMaxByName.has(defAlias)) {
            activeModelName = defAlias;
            activeModelMax = modelMaxByName.get(defAlias);
          }
        } catch (_) {}
      };

      const parseTokenGroups = (arr) => {
        if (!Array.isArray(arr)) return [];
        return arr.map((g) => ({
          label: g.name || g.category || g.groupName || g.type || 'Context',
          tokens: Number(g.numTokens ?? g.tokenCount ?? g.tokens ?? g.estimatedTokens ?? 0)
        })).filter((g) => g.tokens > 0);
      };
)JS") + std::string(R"JS(
      const extractUsageFromMetadata = (metas) => {
        if (!Array.isArray(metas) || metas.length === 0) return null;
        for (let i = metas.length - 1; i >= 0; i--) {
          const cm = metas[i] && metas[i].chatModel;
          if (!cm) continue;
          const cwm = cm.contextWindowMetadata || {};
          const uStats = cm.usage || {};
          let used = Number(cwm.estimatedTokensUsed || 0);
          if (used <= 0) {
            used = Number(uStats.inputTokens || 0) + Number(uStats.cacheReadTokens || 0) + Number(uStats.cacheCreationInputTokens || 0);
          }
          const max = Number(cwm.maxContextTokens || 0);
          const model = cm.modelDisplayName || cm.model || '';
          const groups = parseTokenGroups(cwm.tokenBreakdown && cwm.tokenBreakdown.groups);
          if (used > 0 || max > 0 || model) {
            return { used, max, afterCompaction: 0, model, groups };
          }
        }
        return null;
      };

      const recordCascadeUsage = (cid, parsed) => {
        if (!cid || !parsed) return;
        const max = parsed.max > 0 ? parsed.max : resolveModelMax(parsed.model);
        const used = Math.max(0, Number(parsed.used || 0));
        const model = parsed.model || activeModelName || '';
        const summary = (summaryByCascade[cid] && summaryByCascade[cid].summary) || '';
        if (model) activeModelName = model;
        if (max > 0) activeModelMax = max;

        usageByCascade.set(cid, {
          cascadeId: cid,
          summary,
          model,
          used,
          max,
          afterCompaction: Number(parsed.afterCompaction || 0),
          groups: parsed.groups || []
        });

        const key = `${used}|${max}|${model}`;
        if (cachedSentKey.get(cid) !== key && (used > 0 || max > 0)) {
          cachedSentKey.set(cid, key);
          sendCmd({ action: 'context-usage', cascadeId: cid, used, max, model, title: summary });
        }
      };

      const inspectTrajectoryPayload = (cid, payload) => {
        if (!cid || !payload) return false;
        const traj = payload.trajectory || payload;
        const usage = traj.contextWindowUsage || payload.contextWindowUsage;
        if (usage && (Number(usage.estimatedTokensUsed || 0) > 0 || Number(usage.maxContextTokens || 0) > 0)) {
          recordCascadeUsage(cid, {
            used: Number(usage.estimatedTokensUsed || 0),
            max: Number(usage.maxContextTokens || 0),
            afterCompaction: Number(usage.estimatedAfterCompaction || 0),
            model: '',
            groups: parseTokenGroups(usage.tokenGroups)
          });
          return true;
        }
        const fromMeta = extractUsageFromMetadata(traj.generatorMetadata || payload.generatorMetadata);
        if (fromMeta) {
          recordCascadeUsage(cid, fromMeta);
          return true;
        }
        return false;
      };

      // Passively tap same-origin LanguageServer fetch calls to capture CSRF token, cascadeId, and context metadata.
      const origFetch = window.fetch;
      if (typeof origFetch === 'function' && !origFetch.__snowhaloWrapped) {
        const wrappedFetch = function(input, init) {
          let isLs = false;
          let url = '';
          let reqCid = '';
          try {
            url = typeof input === 'string' ? input : (input && input.url) || '';
            isLs = url.indexOf('/exa.') !== -1 || url.indexOf('LanguageServerService') !== -1;
            if (isLs) {
              const hdrs = (init && init.headers) || (input && input.headers);
              if (hdrs) {
                const tok = typeof hdrs.get === 'function'
                  ? hdrs.get('x-codeium-csrf-token')
                  : (hdrs['x-codeium-csrf-token'] || hdrs['X-Codeium-Csrf-Token']);
                if (tok && tok !== csrfToken) {
                  csrfToken = Array.isArray(tok) ? tok[0] : String(tok);
                  setTimeout(() => void refreshContextUsage(), 120);
                }
              }
              if (init && typeof init.body === 'string' && init.body.includes('cascadeId')) {
                const parsedBody = JSON.parse(init.body);
                if (parsedBody && typeof parsedBody.cascadeId === 'string' && parsedBody.cascadeId) {
                  reqCid = parsedBody.cascadeId;
                  lastCascadeId = reqCid;
                }
              }
            }
          } catch (_) {}
          const p = origFetch.apply(this, arguments);
          if (isLs && p && typeof p.then === 'function') {
            p.then((resp) => {
              if (!resp || !resp.ok || typeof resp.clone !== 'function') return;
              const ct = (resp.headers && resp.headers.get && resp.headers.get('content-type')) || '';
              if (!ct.includes('json')) return;
              if (!/(GetAllCascadeTrajectories|GetCascadeModelConfigData|GetUserStatus)/.test(url)) return;
              resp.clone().json().then((json) => {
                if (!json || typeof json !== 'object') return;
                if (url.includes('GetAllCascadeTrajectories') && json.trajectorySummaries) {
                  summaryByCascade = json.trajectorySummaries;
                } else if (url.includes('GetCascadeModelConfigData') || url.includes('GetUserStatus')) {
                  updateModelConfigs(json);
                }
              }).catch(() => {});
            }).catch(() => {});
          }
          return p;
        };
        wrappedFetch.__snowhaloWrapped = true;
        window.fetch = wrappedFetch;
      }

      const rpcCall = async (method, payload) => {
        const tok = readCsrf();
        const headers = { 'Content-Type': 'application/json' };
        if (tok) headers['x-codeium-csrf-token'] = tok;
        const resp = await origFetch('/exa.language_server_pb.LanguageServerService/' + method, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload || {})
        });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        return resp.json();
      };

      const refreshContextUsage = async (targetCid) => {
        if (!location.protocol.startsWith('http')) return;
        const cids = targetCid ? [targetCid] : collectVisibleCascadeIds();
        try {
          const summariesResp = await rpcCall('GetAllCascadeTrajectories', {});
          summaryByCascade = (summariesResp && summariesResp.trajectorySummaries) || {};
        } catch (_) {}

        if (cids.length === 0) {
          renderAllButtons();
          return;
        }

        for (const cid of cids) {
          try {
            const trajResp = await rpcCall('GetCascadeTrajectory', {
              cascadeId: cid,
              verbosity: 2,
              trajectoryVerbosity: 2
            });
            let ok = inspectTrajectoryPayload(cid, trajResp);
            const totalMeta = Number(trajResp && trajResp.numTotalGeneratorMetadata || 0);
            const loadedMeta = Array.isArray(trajResp?.trajectory?.generatorMetadata) ? trajResp.trajectory.generatorMetadata.length : 0;
            if ((!ok || totalMeta > loadedMeta) && totalMeta > 0) {
              try {
                const gmResp = await rpcCall('GetCascadeTrajectoryGeneratorMetadata', {
                  cascadeId: cid,
                  generatorMetadataOffset: Math.max(0, totalMeta - 6),
                  includeMessages: false
                });
                inspectTrajectoryPayload(cid, gmResp);
              } catch (_) {}
            }
          } catch (_) {}
        }
        renderAllButtons();
      };

      const pushJetboxSandbox = async (lvl) => {
        try {
          const isUnrestricted = lvl.id === 'SNOWHALO_UNRESTRICTED';
          await rpcCall('JetboxWriteState', {
            userConfig: {
              userSettings: {
                enableTerminalSandbox: !isUnrestricted && !!lvl.terminalSandbox,
                sandboxEnabledAtV2Migration: !isUnrestricted && !!lvl.terminalSandbox,
                permissionPreset: isUnrestricted ? 'AGENT_PERMISSION_PRESET_TURBO' : lvl.id,
                autoExecutionPolicy: lvl.autoExec,
                artifactReviewMode: lvl.review,
                browserJsExecutionPolicy: lvl.browserJs
              }
            }
          });
        } catch (_) {}
      };
)JS") + std::string(R"JS(
      const ensureStyle = () => {
        if (document.getElementById('snowhalo-ui-style')) return;
        const style = document.createElement('style');
        style.id = 'snowhalo-ui-style';
        style.textContent = `
          .agy-composer-footer [data-testid="permissions-selector-trigger"] { display: none !important; }
          .sh-tools { display: inline-flex; align-items: center; gap: 2px; flex-shrink: 0; }
          .sh-sb-btn {
            display: inline-flex; align-items: center; gap: 4px; height: 24px;
            padding: 0 7px; border: 0; border-radius: 9999px; background: transparent;
            color: var(--color-muted-foreground, var(--color-secondary-foreground, currentColor));
            font-family: inherit; font-size: 12px; font-weight: 500;
            line-height: 1; white-space: nowrap; cursor: pointer; user-select: none;
            transition: background-color 120ms ease, color 120ms ease;
          }
          .sh-sb-btn:hover, .sh-sb-btn[aria-expanded="true"] {
            background: var(--color-accent, rgba(255, 255, 255, 0.06));
            color: var(--color-foreground, currentColor);
          }
          .sh-sb-btn.is-unrestricted {
            color: var(--color-foreground, currentColor);
          }
          .sh-ctx-btn {
            display: inline-flex; align-items: center; justify-content: center;
            width: 24px; height: 24px; padding: 0; border: 0; border-radius: 9999px;
            background: transparent; color: var(--color-muted-foreground, currentColor);
            cursor: pointer; user-select: none;
            transition: background-color 120ms ease, color 120ms ease;
          }
          .sh-ctx-btn:hover, .sh-ctx-btn[aria-expanded="true"] {
            background: var(--color-accent, rgba(255, 255, 255, 0.06));
            color: var(--color-foreground, currentColor);
          }
          .sh-popover {
            position: fixed; z-index: 1000001; min-width: 224px; max-width: 300px;
            padding: 4px; border-radius: 10px;
            border: 1px solid var(--color-border, rgba(255, 255, 255, 0.08));
            background: var(--color-popover, #181a1f);
            color: var(--color-popover-foreground, rgba(244, 244, 245, 0.92));
            box-shadow: 0 8px 28px rgba(0, 0, 0, 0.42);
            font-family: inherit;
            font-size: 12px;
          }
          .sh-popover.is-light {
            background: var(--color-popover, #ffffff);
            color: var(--color-popover-foreground, #18181b);
            border-color: var(--color-border, rgba(0, 0, 0, 0.09));
            box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
          }
          .sh-pop-head {
            display: flex; align-items: center; justify-content: space-between;
            gap: 8px; padding: 5px 8px 6px; font-size: 11px; font-weight: 500;
            color: var(--color-muted-foreground, rgba(161, 161, 170, 0.78));
            border-bottom: 1px solid var(--color-border, rgba(255, 255, 255, 0.06));
            margin-bottom: 3px;
          }
          .sh-popover.is-light .sh-pop-head {
            color: var(--color-muted-foreground, #71717a);
            border-bottom-color: var(--color-border, rgba(0, 0, 0, 0.07));
          }
          .sh-opt {
            display: flex; align-items: center; justify-content: space-between; gap: 12px;
            width: 100%; padding: 5.5px 8px; border: 0; border-radius: 6px; margin-bottom: 1px;
            background: transparent; color: inherit; font-family: inherit;
            text-align: left; cursor: pointer; transition: background-color 100ms ease;
          }
          .sh-opt:last-child { margin-bottom: 0; }
          .sh-opt:hover { background: var(--color-accent, rgba(255, 255, 255, 0.05)); }
          .sh-opt.is-active { background: var(--color-accent, rgba(255, 255, 255, 0.07)); }
          .sh-popover.is-light .sh-opt:hover { background: var(--color-accent, rgba(0, 0, 0, 0.04)); }
          .sh-popover.is-light .sh-opt.is-active { background: var(--color-accent, rgba(0, 0, 0, 0.06)); }
          .sh-opt-main { display: grid; gap: 1px; min-width: 0; }
          .sh-opt-main strong {
            font-size: 12px; font-weight: 500; line-height: 1.35;
            color: var(--color-popover-foreground, rgba(244, 244, 245, 0.88));
          }
          .sh-opt.is-active .sh-opt-main strong {
            font-weight: 580; color: var(--color-foreground, #ffffff);
          }
          .sh-popover.is-light .sh-opt-main strong { color: var(--color-popover-foreground, #27272a); }
          .sh-popover.is-light .sh-opt.is-active .sh-opt-main strong { color: var(--color-foreground, #09090b); }
          .sh-opt-main small {
            font-size: 11px; line-height: 1.3;
            color: var(--color-muted-foreground, rgba(161, 161, 170, 0.72));
            white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
          }
          .sh-check { flex-shrink: 0; color: var(--color-foreground, currentColor); opacity: .88; }
          .sh-ctx-summary { padding: 6px 8px 8px; display: grid; gap: 8px; }
          .sh-ctx-kv { display: grid; gap: 4px; }
          .sh-ctx-kv-row {
            display: flex; align-items: center; justify-content: space-between; gap: 12px;
            font-size: 11.5px;
          }
          .sh-ctx-kv-row > span:first-child {
            color: var(--color-muted-foreground, rgba(161, 161, 170, 0.88));
          }
          .sh-ctx-bar {
            height: 4px; border-radius: 999px;
            background: var(--color-muted, rgba(128, 128, 128, 0.22));
            overflow: hidden;
          }
          .sh-ctx-bar > span { display: block; height: 100%; border-radius: 999px; transition: width 220ms ease; }
          .sh-mono { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Consolas, monospace); font-variant-numeric: tabular-nums; }
        `;
        (document.head || document.documentElement).appendChild(style);
      };

      const isLightTheme = () => {
        try {
          const root = document.documentElement;
          if (root.classList.contains('dark')) return false;
          if (root.classList.contains('light')) return true;
          const scheme = root.style.colorScheme || getComputedStyle(root).colorScheme;
          if (scheme === 'light') return true;
          if (scheme === 'dark') return false;
          const bg = getComputedStyle(document.body).backgroundColor;
          const m = bg && bg.match(/\d+/g);
          if (m && m.length >= 3) {
            const lum = 0.299 * +m[0] + 0.587 * +m[1] + 0.114 * +m[2];
            if (+(m[3] ?? 255) > 20) return lum > 140;
          }
        } catch (_) {}
        return false;
      };

      const fmtTokens = (n) => {
        if (!Number.isFinite(n) || n <= 0) return '0';
        if (n >= 1000000) return (n / 1000000).toFixed(2).replace(/\.00$/, '') + 'M';
        if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
        return String(Math.round(n));
      };

      const fmtExact = (n) => Number.isFinite(n) && n > 0 ? Math.round(n).toLocaleString('en-US') : '0';

      const getContextDisplayData = (cascadeId, anchorEl) => {
        const footerModel = detectFooterModelLabel(anchorEl);
        const live = cascadeId ? usageByCascade.get(cascadeId) : null;
        const model = (live && live.model) || footerModel || activeModelName || '';
        const max = (live && live.max > 0) ? live.max : resolveModelMax(model);
        const used = live ? Math.max(0, Number(live.used || 0)) : 0;
        const pct = max > 0 ? Math.min(100, Math.max(0, Math.round((used / max) * 100))) : 0;
        const title = (live && live.summary)
          || (cascadeId && summaryByCascade[cascadeId] && summaryByCascade[cascadeId].summary)
          || (cascadeId ? cascadeId.slice(0, 8) : '当前会话');
        return {
          pct,
          used,
          max,
          model,
          title,
          subtitle: `${fmtTokens(used)} / ${fmtTokens(max)}`,
          afterCompaction: (live && live.afterCompaction) || 0,
          groups: (live && live.groups) || []
        };
      };

      const closePopover = () => {
        const old = document.getElementById('snowhalo-popover');
        if (old) old.remove();
        openPopover = null;
        document.querySelectorAll('.sh-sb-btn, .sh-ctx-btn').forEach((el) => el.setAttribute('aria-expanded', 'false'));
      };
)JS") + std::string(R"JS(
      const positionPopover = (pop, anchor) => {
        const rect = anchor.getBoundingClientRect();
        const pw = pop.offsetWidth || 248;
        const ph = pop.offsetHeight || 220;
        const left = Math.max(8, Math.min(rect.right - pw, window.innerWidth - pw - 8));
        const top = rect.top > ph + 16 ? rect.top - ph - 8 : Math.min(window.innerHeight - ph - 8, rect.bottom + 8);
        pop.style.left = left + 'px';
        pop.style.top = top + 'px';
      };

      const showSandboxMenu = (anchor) => {
        if (openPopover && openPopover.kind === 'sandbox') { closePopover(); return; }
        closePopover();
        openPopover = { kind: 'sandbox', anchor };
        anchor.setAttribute('aria-expanded', 'true');
        const pop = document.createElement('div');
        pop.id = 'snowhalo-popover';
        pop.className = 'sh-popover' + (isLightTheme() ? ' is-light' : '');

        const head = document.createElement('div');
        head.className = 'sh-pop-head';
        head.innerHTML = '<span>运行权限</span>';
        pop.appendChild(head);

        for (const lvl of LEVELS) {
          const active = shState.effectiveLevel === lvl.id;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'sh-opt' + (active ? ' is-active' : '');
          btn.innerHTML = `<span class="sh-opt-main"><strong>${lvl.label}</strong><small>${lvl.desc}</small></span>${active ? '<svg class="sh-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>' : ''}`;
          btn.onclick = (ev) => {
            ev.stopPropagation();
            shState.effectiveLevel = lvl.id;
            renderAllButtons();
            closePopover();
            sendCmd({ action: 'set-sandbox', ...lvl });
            void pushJetboxSandbox(lvl);
          };
          pop.appendChild(btn);
        }
        document.body.appendChild(pop);
        positionPopover(pop, anchor);
      };

      const getAccentColor = (pct) => {
        if (pct >= 90) return '#ef4444';
        if (pct >= 70) return '#f59e0b';
        return 'var(--color-primary, #60a5fa)';
      };

      const fillContextPopover = (pop, cid, anchorEl) => {
        const info = getContextDisplayData(cid, anchorEl);
        const strokeColor = getAccentColor(info.pct);
        pop.innerHTML = '';

        const head = document.createElement('div');
        head.className = 'sh-pop-head';
        head.innerHTML = `<span>模型上下文</span><span class="sh-mono">${info.pct}%</span>`;
        pop.appendChild(head);

        const body = document.createElement('div');
        body.className = 'sh-ctx-summary';

        if (info.model) {
          const modelEl = document.createElement('div');
          modelEl.style.cssText = 'font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
          modelEl.textContent = info.model;
          modelEl.title = info.model;
          body.appendChild(modelEl);
        }

        const kv = document.createElement('div');
        kv.className = 'sh-ctx-kv';
        const mkKv = (label, valText, titleText) => {
          const r = document.createElement('div');
          r.className = 'sh-ctx-kv-row';
          const l = document.createElement('span');
          l.textContent = label;
          const v = document.createElement('span');
          v.className = 'sh-mono';
          v.style.fontWeight = '600';
          v.textContent = valText;
          if (titleText) v.title = titleText;
          r.appendChild(l);
          r.appendChild(v);
          return r;
        };
        kv.appendChild(mkKv('当前上下文', `${fmtTokens(info.used)}`, `${fmtExact(info.used)} tokens`));
        kv.appendChild(mkKv('最大上下文', `${fmtTokens(info.max)}`, `${fmtExact(info.max)} tokens`));
        if (info.afterCompaction > 0) {
          kv.appendChild(mkKv('压缩后预估', `~${fmtTokens(info.afterCompaction)}`, `${fmtExact(info.afterCompaction)} tokens`));
        }
        body.appendChild(kv);

        const bar = document.createElement('div');
        bar.className = 'sh-ctx-bar';
        bar.innerHTML = `<span style="width:${info.pct}%;background:${strokeColor};"></span>`;
        body.appendChild(bar);

        if (info.groups.length > 0) {
          const grpWrap = document.createElement('div');
          grpWrap.style.cssText = 'display:grid;gap:3px;padding-top:3px;border-top:1px solid var(--color-border, rgba(255,255,255,0.08));';
          for (const g of info.groups.slice(0, 5)) {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;justify-content:space-between;font-size:11px;opacity:.78;';
            const nameEl = document.createElement('span');
            nameEl.textContent = g.label;
            const valEl = document.createElement('span');
            valEl.className = 'sh-mono';
            valEl.textContent = fmtTokens(g.tokens);
            row.appendChild(nameEl);
            row.appendChild(valEl);
            grpWrap.appendChild(row);
          }
          body.appendChild(grpWrap);
        }
        pop.appendChild(body);
      };

      const showContextPopover = (anchor) => {
        if (openPopover && openPopover.kind === 'ctx') { closePopover(); return; }
        closePopover();
        const cid = getPaneCascadeId(anchor);
        openPopover = { kind: 'ctx', anchor, cascadeId: cid };
        anchor.setAttribute('aria-expanded', 'true');
        void refreshContextUsage(cid || undefined);
        sendCmd({ action: 'sync' });

        const pop = document.createElement('div');
        pop.id = 'snowhalo-popover';
        pop.className = 'sh-popover' + (isLightTheme() ? ' is-light' : '');
        pop.style.minWidth = '248px';
        fillContextPopover(pop, cid, anchor);

        document.body.appendChild(pop);
        positionPopover(pop, anchor);
      };

      const renderButtonContent = (tools) => {
        const sbBtn = tools.querySelector('.sh-sb-btn');
        const ctxBtn = tools.querySelector('.sh-ctx-btn');
        const current = LEVELS.find((l) => l.id === shState.effectiveLevel) || { id: shState.effectiveLevel, label: '沙箱' };

        if (sbBtn) {
          sbBtn.className = 'sh-sb-btn' + (current.id === 'SNOWHALO_UNRESTRICTED' ? ' is-unrestricted' : '');
          sbBtn.title = `SnowHalo 沙箱等级：${current.label}（点击切换）`;
          sbBtn.innerHTML = `<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg><span>${current.label}</span><svg width="10.5" height="10.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="opacity:.65"><polyline points="6 9 12 15 18 9"/></svg>`;
        }

        if (ctxBtn) {
          ctxBtn.style.display = shState.contextDisplay === false ? 'none' : 'inline-flex';
          const info = getContextDisplayData(getPaneCascadeId(tools), tools);
          const r = 7.5;
          const circ = 2 * Math.PI * r;
          const dashOffset = circ * (1 - Math.min(100, Math.max(0, info.pct)) / 100);
          const color = getAccentColor(info.pct);
          ctxBtn.title = `模型上下文 ${info.pct}%（${info.subtitle}）`;
          ctxBtn.innerHTML = `<svg width="18" height="18" viewBox="0 0 20 20" style="transform:rotate(-90deg)"><circle cx="10" cy="10" r="${r}" fill="none" stroke="currentColor" stroke-opacity="0.2" stroke-width="2.2"/><circle cx="10" cy="10" r="${r}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${dashOffset.toFixed(2)}"/></svg>`;
        }
      };

      const mountToolsInFooter = (footer) => {
        if (!footer || footer.querySelector('[data-sh-tools="1"]')) return;
        const tools = document.createElement('span');
        tools.className = 'sh-tools';
        tools.setAttribute('data-sh-tools', '1');

        const sbBtn = document.createElement('button');
        sbBtn.type = 'button';
        sbBtn.className = 'sh-sb-btn';
        sbBtn.setAttribute('aria-expanded', 'false');
        sbBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); showSandboxMenu(sbBtn); };

        const ctxBtn = document.createElement('button');
        ctxBtn.type = 'button';
        ctxBtn.className = 'sh-ctx-btn';
        ctxBtn.setAttribute('aria-expanded', 'false');
        ctxBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); showContextPopover(ctxBtn); };

        tools.appendChild(sbBtn);
        tools.appendChild(ctxBtn);
        renderButtonContent(tools);

        const rightBox = footer.querySelector(':scope > div.shrink-0');
        if (rightBox) {
          rightBox.insertBefore(tools, rightBox.firstChild);
          return;
        }
        const sendWrap = footer.querySelector('[data-testid="chat-composer-send-wrapper"]') || footer.lastElementChild;
        tools.style.marginLeft = 'auto';
        if (sendWrap && sendWrap.parentElement === footer) footer.insertBefore(tools, sendWrap);
        else footer.appendChild(tools);
      };

      const renderAllButtons = () => {
        document.querySelectorAll('[data-sh-tools="1"]').forEach(renderButtonContent);
        if (openPopover && openPopover.kind === 'ctx') {
          const pop = document.getElementById('snowhalo-popover');
          if (pop) {
            const activeCid = openPopover.cascadeId || getPaneCascadeId(openPopover.anchor);
            openPopover.cascadeId = activeCid;
            fillContextPopover(pop, activeCid, openPopover.anchor);
            positionPopover(pop, openPopover.anchor);
          }
        }
      };

      const syncComposerControls = () => {
        syncRaf = 0;
        if (!location.protocol.startsWith('http')) return;
        ensureStyle();
        document.querySelectorAll('.agy-composer-footer').forEach(mountToolsInFooter);
      };

      const scheduleSync = () => {
        if (syncRaf) return;
        syncRaf = requestAnimationFrame(syncComposerControls);
      };

      window.__snowhaloSyncState = (next) => {
        if (next && typeof next === 'object') {
          shState = { ...shState, ...next };
          window.__snowhaloMarkdownMenu = shState.markdownMenu !== false;
          renderAllButtons();
        }
      };
)JS") + std::string(R"JS(
      // Existing Markdown file right-click Explorer reveal menu
      const menuId = 'snowhalo-ctx-menu';
      const closeMdMenu = () => { const m = document.getElementById(menuId); if (m) m.remove(); };
      const extractPath = (target) => {
        const a = target?.closest?.('a[href]');
        if (a) {
          const href = a.getAttribute('href') || '';
          if (/^file:\/\//i.test(href)) {
            let p = decodeURIComponent(href.replace(/^file:\/\/+/i, '')).split(/[?#]/)[0];
            if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
            return p.replace(/\//g, '\\');
          }
        }
        const sel = (window.getSelection?.()?.toString() || '').trim();
        const cand = sel || (target?.closest?.('code, a, span, p, li, td')?.textContent || '').trim();
        const m = cand.match(/^([A-Za-z]:[\\/][^<>:"|?*\r\n]+|\\\\[^\\/]+[\\/][^<>:"|?*\r\n]+)/);
        if (!m) return '';
        let p = m[1].trim().replace(/[),.;:'"]+$/, '');
        p = p.replace(/#L\d+(?:-L?\d+)?$/i, '').replace(/:\d+(?::\d+)?$/, '');
        return p.replace(/\//g, '\\');
      };

      document.addEventListener('click', (e) => {
        closeMdMenu();
        const pop = document.getElementById('snowhalo-popover');
        if (pop && !pop.contains(e.target) && !(openPopover && openPopover.anchor.contains(e.target))) {
          closePopover();
        }
      }, true);
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { closeMdMenu(); closePopover(); }
      }, true);
      document.addEventListener('contextmenu', (e) => {
        closeMdMenu();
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
          btn.onclick = (ev) => { ev.stopPropagation(); closeMdMenu(); onClick(); };
          return btn;
        };
        menu.appendChild(mkItem('在资源管理器中打开', () => console.debug('__SNOWHALO_REVEAL__:' + fsPath)));
        menu.appendChild(mkItem('复制路径', () => navigator.clipboard?.writeText(fsPath).catch(() => {})));
        (document.body || document.documentElement).appendChild(menu);
      }, true);

      if (location.protocol.startsWith('http')) {
        const obs = new MutationObserver(scheduleSync);
        obs.observe(document.documentElement, { childList: true, subtree: true });
        syncComposerControls();
        sendCmd({ action: 'sync' });
        setTimeout(refreshContextUsage, 900);
        pollTimer = setInterval(() => {
          if (document.visibilityState === 'visible') {
            void refreshContextUsage();
            sendCmd({ action: 'sync' });
          }
        }, 4500);
      }
    }

    const pageJs = '(' + snowhaloPageBootstrap.toString() + ')();';
    const attach = (wc) => {
      if (!wc || wc.isDestroyed() || wc.__snowhaloAttached) return;
      wc.__snowhaloAttached = true;
      const inject = () => {
        if (wc.isDestroyed()) return;
        const u = wc.getURL?.() || '';
        if (!u || u.startsWith('data:')) return;
        wc.executeJavaScript(pageJs, true).then(() => pushState(wc)).catch(() => {});
      };
      wc.on('did-finish-load', inject);
      wc.on('dom-ready', inject);
      wc.on('console-message', (_ev, _level, msg) => {
        if (typeof msg !== 'string') return;
        if (msg.startsWith('__SNOWHALO_REVEAL__:')) {
          revealPath(msg.slice('__SNOWHALO_REVEAL__:'.length).trim());
          return;
        }
        if (msg.startsWith('__SNOWHALO_CMD__:')) {
          try {
            const cmd = JSON.parse(msg.slice('__SNOWHALO_CMD__:'.length));
            if (cmd.action === 'sync') pushState(wc);
            else if (cmd.action === 'set-sandbox') applySandboxPreset(cmd);
            else if (cmd.action === 'open-explorer') revealPath(cmd.path);
            else if (cmd.action === 'context-usage') saveContextCache(cmd);
          } catch (_) {}
        }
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
})();)JS");
    return script;
}

void OnClosed(void* handle) {
    HeapFree(GetProcessHeap(), 0, handle);
}

void OnUvAsync(void* handle) {
    bool syncOnly = InterlockedExchange(&g_syncPending, 0) != 0;
    bool mdEnabled = InterlockedCompareExchange(&g_markdownMenuEnabled, 0, 0) != 0;
    bool ctxEnabled = InterlockedCompareExchange(&g_contextDisplayEnabled, 0, 0) != 0;

    std::string syncJs = std::string(
        "(() => { globalThis.__snowhaloMarkdownMenu = ") + (mdEnabled ? "true" : "false") +
        "; globalThis.__snowhaloContextDisplay = " + (ctxEnabled ? "true" : "false") +
        "; if (globalThis.__snowhaloPushState) globalThis.__snowhaloPushState(); })();";

    const std::string& full = HookScript();
    const char* src = syncOnly ? syncJs.c_str() : full.c_str();
    size_t len = syncOnly ? syncJs.size() : full.size();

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
            g_api.new_string(&str, isolate, src, 0, static_cast<int>(len));
            if (str) g_api.compile(&compiled, ctx, str, nullptr);
            if (compiled) g_api.run(compiled, &result, ctx);
        }
        g_api.catch_dtor(catcher);
        g_api.scope_dtor(scope);
    }
    g_api.close(handle, OnClosed);
}

void PostSyncUv() {
    if (!g_apiLoaded) return;
    void* uvLoop = g_api.loop();
    if (!uvLoop) return;
    void* handle = HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, g_api.handle_size(1));
    if (!handle) return;
    InterlockedExchange(&g_syncPending, 1);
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

void SyncConfig(bool markdownMenuEnabled, bool contextDisplayEnabled) {
    InterlockedExchange(&g_markdownMenuEnabled, markdownMenuEnabled ? 1 : 0);
    InterlockedExchange(&g_contextDisplayEnabled, contextDisplayEnabled ? 1 : 0);
    PostSyncUv();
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
