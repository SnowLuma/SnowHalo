(() => {
  if (window.__snowhaloPageWired || !location.protocol.startsWith('http')) return;
  window.__snowhaloPageWired = true;

  const LEVELS = [
    {
      id: 'SNOWHALO_UNRESTRICTED',
      label: '无限制',
      hint: '无沙盒',
      desc: '直通桌面并关闭终端沙盒',
      terminalSandbox: false,
      autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER',
      review: 'ARTIFACT_REVIEW_MODE_TURBO',
      browserJs: 'BROWSER_JS_EXECUTION_POLICY_TURBO'
    },
    {
      id: 'AGENT_PERMISSION_PRESET_TURBO',
      label: 'Turbo',
      hint: '高权限',
      desc: '原生高权限预设',
      terminalSandbox: false,
      autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER',
      review: 'ARTIFACT_REVIEW_MODE_TURBO',
      browserJs: 'BROWSER_JS_EXECUTION_POLICY_TURBO'
    },
    {
      id: 'AGENT_PERMISSION_PRESET_AUTO',
      label: 'Auto',
      hint: '自动',
      desc: '由模型自动判断',
      terminalSandbox: true,
      autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_AUTO',
      review: 'ARTIFACT_REVIEW_MODE_AUTO',
      browserJs: 'BROWSER_JS_EXECUTION_POLICY_MODEL_DECIDES'
    },
    {
      id: 'AGENT_PERMISSION_PRESET_DEFAULT',
      label: 'Default',
      hint: '沙盒',
      desc: '原生默认沙盒隔离',
      terminalSandbox: true,
      autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX',
      review: 'ARTIFACT_REVIEW_MODE_AUTO',
      browserJs: 'BROWSER_JS_EXECUTION_POLICY_MODEL_DECIDES'
    },
    {
      id: 'AGENT_PERMISSION_PRESET_VETTED',
      label: 'Vetted',
      hint: '白名单',
      desc: '仅信任命令免确认',
      terminalSandbox: true,
      autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX',
      review: 'ARTIFACT_REVIEW_MODE_AUTO',
      browserJs: 'BROWSER_JS_EXECUTION_POLICY_ALWAYS_ASK'
    },
    {
      id: 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW',
      label: 'Request Review',
      hint: '需确认',
      desc: '命令与产物均需确认',
      terminalSandbox: false,
      autoExec: 'CASCADE_COMMANDS_AUTO_EXECUTION_OFF',
      review: 'ARTIFACT_REVIEW_MODE_ALWAYS',
      browserJs: 'BROWSER_JS_EXECUTION_POLICY_ALWAYS_ASK'
    }
  ];

  const DEFAULT_MAX_CONTEXT = 512000;
  const LS_PREFIX = '/exa.language_server_pb.LanguageServerService/';
  const PARSE_METHODS = new Set([
    'GetAllCascadeTrajectories',
    'GetCascadeModelConfigData',
    'GetUserStatus',
    'GetCascadeTrajectoryGeneratorMetadata'
  ]);
  const BUMP_METHODS = new Set([
    'SendUserCascadeMessage',
    'HandleCascadeUserInteraction',
    'GetCascadeTrajectorySteps',
    'StartCascade',
    'GetCascadeTrajectory'
  ]);

  let shState = {
    effectiveLevel: 'SNOWHALO_UNRESTRICTED',
    markdownMenu: true,
    contextDisplay: true,
    hideVoiceButtons: true,
    chineseLocalization: false
  };
  let csrfToken = '';
  let lastCascadeId = '';
  let activeModelName = '';
  let activeModelMax = DEFAULT_MAX_CONTEXT;
  const modelMaxByName = new Map();
  const usageByCascade = new Map();
  const metaStateByCascade = new Map();
  let summaryByCascade = {};
  let openPopover = null;
  let syncTimer = 0;
  let refreshTimer = 0;
  let pendingRefreshCid = '';

  const sendCmd = (obj) => {
    try { console.debug('__SNOWHALO__:' + JSON.stringify(obj)); } catch (_) {}
  };

  const readCsrf = () => {
    if (csrfToken) return csrfToken;
    csrfToken = window.__APP_CONFIG__?.csrfToken
      || (() => { try { return window.localStorage?.getItem('agy_session_csrf_token') || ''; } catch (_) { return ''; } })();
    return csrfToken;
  };

  const readFiberCascadeId = (node) => {
    let cur = node;
    for (let step = 0; cur && step < 4; step++, cur = cur.parentElement) {
      const fk = Object.keys(cur).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactProps$'));
      if (!fk) continue;
      let fiber = cur[fk];
      for (let d = 0; fiber && d < 12; d++, fiber = fiber.return) {
        const p = fiber.memoizedProps || fiber;
        const cid = p?.cascadeId || p?.conversationId || p?.activeCascadeId;
        if (typeof cid === 'string' && cid && cid !== 'conversation') return cid;
      }
    }
    return '';
  };

  const getPaneCascadeId = (el) => {
    const direct = el?.closest?.('[data-cascade-id]')?.getAttribute('data-cascade-id');
    if (direct && direct !== 'conversation') return direct;

    const qsCid = new URLSearchParams(location.search).get('cascadeId');
    if (qsCid && qsCid !== 'conversation') return qsCid;

    const hashQ = location.hash?.indexOf('?');
    if (hashQ >= 0) {
      const hCid = new URLSearchParams(location.hash.slice(hashQ)).get('cascadeId');
      if (hCid && hCid !== 'conversation') return hCid;
    }

    const fiberCid = readFiberCascadeId(el);
    if (fiberCid) return fiberCid;

    return lastCascadeId && document.querySelectorAll('[data-sh-tools="1"]').length <= 1 ? lastCascadeId : '';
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
    const footer = toolsEl?.closest?.('.agy-composer-footer') || document.querySelector('.agy-composer-footer');
    const btn = footer?.querySelector('[data-testid="model-selector-trigger"]');
    if (!btn) return '';
    const text = btn.textContent?.trim();
    if (text) return text;
    const aria = btn.getAttribute('aria-label') || '';
    const prefix = 'Select model, current: ';
    return aria.startsWith(prefix) ? aria.slice(prefix.length).trim() : '';
  };

  const resolveModelMax = (modelLabel) => {
    if (!modelLabel) return activeModelMax || DEFAULT_MAX_CONTEXT;
    if (modelMaxByName.has(modelLabel)) return modelMaxByName.get(modelLabel);
    const low = modelLabel.toLowerCase();
    for (const [k, v] of modelMaxByName) {
      const kl = k.toLowerCase();
      if (low.includes(kl) || kl.includes(low)) return v;
    }
    return activeModelMax || DEFAULT_MAX_CONTEXT;
  };

  const updateModelConfigs = (data) => {
    const root = data?.cascadeModelConfigData || data;
    if (!root || typeof root !== 'object') return;
    if (Array.isArray(root.clientModelConfigs)) {
      for (const c of root.clientModelConfigs) {
        const label = c?.label || c?.modelOrAlias?.model || '';
        const maxT = Number(c?.maxTokens || c?.maxContextTokens || 0);
        if (label && maxT > 0) modelMaxByName.set(label, maxT);
      }
    }
    const def = root.defaultOverrideModelConfig?.modelOrAlias;
    const defAlias = def?.model || def?.alias || '';
    if (defAlias && modelMaxByName.has(defAlias)) {
      activeModelName = defAlias;
      activeModelMax = modelMaxByName.get(defAlias);
    }
  };

  const extractUsageFromMetadata = (metas) => {
    if (!Array.isArray(metas) || metas.length === 0) return null;
    for (let i = metas.length - 1; i >= 0; i--) {
      const cm = metas[i]?.chatModel;
      if (!cm) continue;
      const cwm = cm.contextWindowMetadata || {};
      const u = cm.usage || {};
      const used = Number(cwm.estimatedTokensUsed || 0)
        || (Number(u.inputTokens || 0) + Number(u.cacheReadTokens || 0) + Number(u.cacheCreationInputTokens || 0));
      const max = Number(cwm.maxContextTokens || 0);
      const model = cm.modelDisplayName || cm.model || '';
      const rawGroups = Array.isArray(cwm.tokenBreakdown?.groups) ? cwm.tokenBreakdown.groups : [];
      const groups = rawGroups
        .map((g) => ({ label: g.name || g.category || g.type || 'Context', tokens: Number(g.numTokens || 0) }))
        .filter((g) => g.tokens > 0);
      if (used > 0 || max > 0 || model) return { used, max, model, groups };
    }
    return null;
  };

  const recordCascadeUsage = (cid, parsed) => {
    if (!cid || !parsed) return;
    const max = parsed.max > 0 ? parsed.max : resolveModelMax(parsed.model);
    const used = Math.max(0, Number(parsed.used || 0));
    const model = parsed.model || activeModelName || '';
    if (model) activeModelName = model;
    if (max > 0) activeModelMax = max;

    usageByCascade.set(cid, { model, used, max, groups: parsed.groups });
  };

  const inspectTrajectoryPayload = (cid, payload) => {
    if (!cid || !payload) return false;
    const fromMeta = extractUsageFromMetadata(payload.trajectory?.generatorMetadata || payload.generatorMetadata);
    if (!fromMeta) return false;
    recordCascadeUsage(cid, fromMeta);
    return true;
  };

  const scheduleContextRefresh = (cid, delayMs = 1500) => {
    if (shState.contextDisplay === false) return;
    if (cid) pendingRefreshCid = cid;
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = 0;
      const target = pendingRefreshCid;
      pendingRefreshCid = '';
      void refreshContextUsage(target || undefined, true);
    }, delayMs);
  };

  const origFetch = window.fetch;
  let wrappedFetch = null;
  if (typeof origFetch === 'function' && !origFetch.__snowhaloWrapped) {
    wrappedFetch = function(input, init) {
      const url = typeof input === 'string' ? input : input?.url || '';
      const lsPos = url.indexOf(LS_PREFIX);
      if (lsPos === -1) return origFetch.apply(this, arguments);

      const method = url.slice(lsPos + LS_PREFIX.length).split('?')[0];
      const hdrs = init?.headers || input?.headers;
      const tok = typeof hdrs?.get === 'function'
        ? hdrs.get('x-codeium-csrf-token')
        : (hdrs?.['x-codeium-csrf-token'] || hdrs?.['X-Codeium-Csrf-Token']);
      if (tok && tok !== csrfToken) {
        csrfToken = String(Array.isArray(tok) ? tok[0] : tok);
        scheduleContextRefresh('', 300);
      }

      const promise = origFetch.apply(this, arguments);
      const isParse = PARSE_METHODS.has(method);
      const isBump = !isParse && BUMP_METHODS.has(method);
      if (!isParse && !isBump) return promise;

      let reqCid = '';
      if (typeof init?.body === 'string' && init.body.includes('cascadeId')) {
        try {
          reqCid = JSON.parse(init.body)?.cascadeId || '';
          if (reqCid) lastCascadeId = reqCid;
        } catch (_) {}
      }

      promise.then((resp) => {
        if (!resp?.ok) return;
        if (isBump) {
          scheduleContextRefresh(reqCid || lastCascadeId, 1600);
          return;
        }
        if (typeof resp.clone !== 'function') return;
        if (!resp.headers?.get?.('content-type')?.includes('json')) return;
        resp.clone().json().then((json) => {
          if (!json || typeof json !== 'object') return;
          if (method === 'GetAllCascadeTrajectories' && json.trajectorySummaries) {
            summaryByCascade = json.trajectorySummaries;
            scheduleContextRefresh('', 800);
          } else if (method === 'GetCascadeModelConfigData' || method === 'GetUserStatus') {
            updateModelConfigs(json);
          } else if (method === 'GetCascadeTrajectoryGeneratorMetadata' && reqCid) {
            if (inspectTrajectoryPayload(reqCid, json)) renderAllButtons();
          }
        }).catch(() => {});
      }).catch(() => {});

      return promise;
    };
    wrappedFetch.__snowhaloWrapped = true;
  }

  const syncFetchHook = () => {
    if (!wrappedFetch || typeof origFetch !== 'function') return;
    const enabled = shState.contextDisplay !== false;
    if (enabled && window.fetch === origFetch) {
      window.fetch = wrappedFetch;
    } else if (!enabled && window.fetch === wrappedFetch) {
      window.fetch = origFetch;
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = 0;
      }
    }
  };
  syncFetchHook();

  const rpcCall = async (method, payload) => {
    const tok = readCsrf();
    const headers = tok ? { 'Content-Type': 'application/json', 'x-codeium-csrf-token': tok } : { 'Content-Type': 'application/json' };
    const resp = await origFetch(LS_PREFIX + method, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload || {})
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.json();
  };

  const refreshOneCascade = async (cid, force) => {
    if (!cid) return;
    let ms = metaStateByCascade.get(cid);
    if (!ms) {
      ms = { totalMeta: 0, mtime: '', inFlight: false };
      metaStateByCascade.set(cid, ms);
    }
    if (ms.inFlight) return;

    const sum = summaryByCascade[cid];
    const currentMtime = sum?.lastModifiedTime || sum?.lastUserInputTime || String(sum?.stepCount || '');
    if (!force && ms.totalMeta > 0 && currentMtime && ms.mtime === currentMtime && usageByCascade.has(cid)) return;

    ms.inFlight = true;
    try {
      if (ms.totalMeta > 0) {
        const offset = Math.max(0, ms.totalMeta - 2);
        const gmResp = await rpcCall('GetCascadeTrajectoryGeneratorMetadata', {
          cascadeId: cid,
          generatorMetadataOffset: offset,
          includeMessages: false
        });
        const list = Array.isArray(gmResp?.generatorMetadata) ? gmResp.generatorMetadata : [];
        const total = Number(gmResp?.numTotalGeneratorMetadata || (offset + list.length));
        if (total > ms.totalMeta) ms.totalMeta = total;
        if (total > offset + list.length) {
          const tailResp = await rpcCall('GetCascadeTrajectoryGeneratorMetadata', {
            cascadeId: cid,
            generatorMetadataOffset: Math.max(0, total - 3),
            includeMessages: false
          });
          inspectTrajectoryPayload(cid, tailResp);
        } else {
          inspectTrajectoryPayload(cid, gmResp);
        }
        if (currentMtime) ms.mtime = currentMtime;
        return;
      }

      const trajResp = await rpcCall('GetCascadeTrajectory', { cascadeId: cid, verbosity: 2, trajectoryVerbosity: 2 });
      const ok = inspectTrajectoryPayload(cid, trajResp);
      const totalMeta = Number(trajResp?.numTotalGeneratorMetadata || 0);
      const loadedLen = Array.isArray(trajResp?.trajectory?.generatorMetadata) ? trajResp.trajectory.generatorMetadata.length : 0;
      if (totalMeta > 0) ms.totalMeta = totalMeta;
      if ((!ok || totalMeta > loadedLen) && totalMeta > 0) {
        const gmResp = await rpcCall('GetCascadeTrajectoryGeneratorMetadata', {
          cascadeId: cid,
          generatorMetadataOffset: Math.max(0, totalMeta - 4),
          includeMessages: false
        });
        inspectTrajectoryPayload(cid, gmResp);
      }
      if (currentMtime) ms.mtime = currentMtime;
    } catch (_) {
    } finally {
      ms.inFlight = false;
    }
  };

  const refreshContextUsage = async (targetCid, force = false) => {
    if (!location.protocol.startsWith('http') || shState.contextDisplay === false) return;
    if (Object.keys(summaryByCascade).length === 0) {
      try {
        summaryByCascade = (await rpcCall('GetAllCascadeTrajectories', {}))?.trajectorySummaries || {};
      } catch (_) {}
    }

    const cids = targetCid ? [targetCid] : collectVisibleCascadeIds();
    if (cids.length === 0) {
      renderAllButtons();
      return;
    }
    await Promise.all(cids.map((cid) => refreshOneCascade(cid, force)));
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

  const ensureStyle = () => {
    if (document.getElementById('snowhalo-ui-style')) return;
    const css = typeof window.__SNOWHALO_CSS__ === 'string' ? window.__SNOWHALO_CSS__ : '';
    if (!css) return;
    const style = document.createElement('style');
    style.id = 'snowhalo-ui-style';
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  };

  const isLightTheme = () => {
    const root = document.documentElement;
    if (root.classList.contains('dark')) return false;
    if (root.classList.contains('light')) return true;
    const scheme = root.style.colorScheme || getComputedStyle(root).colorScheme;
    if (scheme === 'light' || scheme === 'dark') return scheme === 'light';
    const m = getComputedStyle(document.body).backgroundColor.match(/\d+/g);
    if (!m || m.length < 3 || Number(m[3] ?? 255) <= 20) return false;
    return 0.299 * +m[0] + 0.587 * +m[1] + 0.114 * +m[2] > 140;
  };

  const fmtTokens = (n) => {
    if (!Number.isFinite(n) || n <= 0) return '0';
    if (n >= 1000000) return `${(n / 1000000).toFixed(2).replace(/\.00$/, '')}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K`;
    return String(Math.round(n));
  };

  const fmtExact = (n) => (Number.isFinite(n) && n > 0 ? Math.round(n).toLocaleString('en-US') : '0');

  const getContextDisplayData = (cascadeId, anchorEl) => {
    const live = cascadeId ? usageByCascade.get(cascadeId) : null;
    const model = live?.model || detectFooterModelLabel(anchorEl) || activeModelName || '';
    const max = live?.max > 0 ? live.max : resolveModelMax(model);
    const used = Math.max(0, Number(live?.used || 0));
    const pct = max > 0 ? Math.min(100, Math.max(0, Math.round((used / max) * 100))) : 0;
    return {
      pct,
      used,
      max,
      model,
      subtitle: `${fmtTokens(used)} / ${fmtTokens(max)}`,
      groups: live?.groups || []
    };
  };

  const closePopover = () => {
    document.getElementById('snowhalo-popover')?.remove();
    openPopover = null;
    document.querySelectorAll('.sh-sb-btn, .sh-ctx-btn').forEach((el) => el.setAttribute('aria-expanded', 'false'));
  };

  const positionPopover = (pop, anchor) => {
    const rect = anchor.getBoundingClientRect();
    const pw = pop.offsetWidth || 240;
    const ph = pop.offsetHeight || 210;
    const left = Math.max(8, Math.min(rect.right - pw, window.innerWidth - pw - 8));
    const top = rect.top > ph + 16 ? rect.top - ph - 8 : Math.min(window.innerHeight - ph - 8, rect.bottom + 8);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  };

  const showSandboxMenu = (anchor) => {
    if (openPopover?.kind === 'sandbox') { closePopover(); return; }
    closePopover();
    openPopover = { kind: 'sandbox', anchor };
    anchor.setAttribute('aria-expanded', 'true');

    const pop = document.createElement('div');
    pop.id = 'snowhalo-popover';
    pop.className = `sh-popover${isLightTheme() ? ' is-light' : ''}`;

    const head = document.createElement('div');
    head.className = 'sh-pop-head is-flat';
    head.textContent = '运行权限';
    pop.appendChild(head);

    for (const lvl of LEVELS) {
      const active = shState.effectiveLevel === lvl.id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `sh-opt${active ? ' is-active' : ''}`;
      btn.title = lvl.desc;
      btn.innerHTML = `<span class="sh-opt-main"><strong>${lvl.label}</strong><small>${lvl.hint}</small></span>${active ? '<svg class="sh-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>' : ''}`;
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

  const mkKvRow = (label, valText, titleText) => {
    const r = document.createElement('div');
    r.className = 'sh-ctx-kv-row';
    const l = document.createElement('span');
    l.textContent = label;
    const v = document.createElement('span');
    v.className = 'sh-mono';
    v.style.fontWeight = '600';
    v.textContent = valText;
    if (titleText) v.title = titleText;
    r.append(l, v);
    return r;
  };

  const fillContextPopover = (pop, cid, anchorEl) => {
    const info = getContextDisplayData(cid, anchorEl);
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
    kv.appendChild(mkKvRow('当前上下文', fmtTokens(info.used), `${fmtExact(info.used)} tokens`));
    kv.appendChild(mkKvRow('最大上下文', fmtTokens(info.max), `${fmtExact(info.max)} tokens`));
    body.appendChild(kv);

    const bar = document.createElement('div');
    bar.className = 'sh-ctx-bar';
    bar.innerHTML = `<span style="width:${info.pct}%;background:${getAccentColor(info.pct)};"></span>`;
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
        row.append(nameEl, valEl);
        grpWrap.appendChild(row);
      }
      body.appendChild(grpWrap);
    }
    pop.appendChild(body);
  };

  const showContextPopover = (anchor) => {
    if (openPopover?.kind === 'ctx') { closePopover(); return; }
    closePopover();
    const cid = getPaneCascadeId(anchor);
    openPopover = { kind: 'ctx', anchor, cascadeId: cid };
    anchor.setAttribute('aria-expanded', 'true');
    void refreshContextUsage(cid || undefined, true);

    const pop = document.createElement('div');
    pop.id = 'snowhalo-popover';
    pop.className = `sh-popover${isLightTheme() ? ' is-light' : ''}`;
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
      const sbSig = `${current.id}|${current.label}`;
      if (sbBtn.dataset.shSig !== sbSig) {
        sbBtn.dataset.shSig = sbSig;
        sbBtn.className = `sh-sb-btn${current.id === 'SNOWHALO_UNRESTRICTED' ? ' is-unrestricted' : ''}`;
        sbBtn.title = `SnowHalo 运行权限：${current.label}（点击切换）`;
        sbBtn.innerHTML = `<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg><span>${current.label}</span><svg width="10.5" height="10.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="opacity:.65"><polyline points="6 9 12 15 18 9"/></svg>`;
      }
    }

    if (!ctxBtn) return;
    if (shState.contextDisplay === false) {
      if (ctxBtn.dataset.shSig !== 'hidden') {
        ctxBtn.dataset.shSig = 'hidden';
        ctxBtn.style.display = 'none';
      }
      return;
    }

    const info = getContextDisplayData(getPaneCascadeId(tools), tools);
    const color = getAccentColor(info.pct);
    const ctxSig = `${info.pct}|${info.subtitle}|${color}`;
    if (ctxBtn.dataset.shSig !== ctxSig) {
      ctxBtn.dataset.shSig = ctxSig;
      ctxBtn.style.display = 'inline-flex';
      const r = 7.5;
      const circ = 2 * Math.PI * r;
      const dashOffset = circ * (1 - info.pct / 100);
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

    tools.append(sbBtn, ctxBtn);
    renderButtonContent(tools);

    const rightBox = footer.querySelector(':scope > div.shrink-0');
    if (rightBox) {
      rightBox.insertBefore(tools, rightBox.firstChild);
      return;
    }
    tools.style.marginLeft = 'auto';
    footer.appendChild(tools);
  };

  const renderAllButtons = () => {
    document.querySelectorAll('[data-sh-tools="1"]').forEach(renderButtonContent);
    if (openPopover?.kind !== 'ctx') return;
    const pop = document.getElementById('snowhalo-popover');
    if (!pop) return;
    openPopover.cascadeId = openPopover.cascadeId || getPaneCascadeId(openPopover.anchor);
    fillContextPopover(pop, openPopover.cascadeId, openPopover.anchor);
    positionPopover(pop, openPopover.anchor);
  };

  const syncComposerControls = () => {
    syncTimer = 0;
    if (!location.protocol.startsWith('http')) return;
    ensureStyle();
    let mountedNew = false;
    document.querySelectorAll('.agy-composer-footer').forEach((footer) => {
      if (!footer.querySelector('[data-sh-tools="1"]')) {
        mountToolsInFooter(footer);
        mountedNew = true;
      }
    });
    if (mountedNew) scheduleContextRefresh('', 300);
  };

  const scheduleSync = () => {
    if (!syncTimer) syncTimer = setTimeout(syncComposerControls, 140);
  };

  window.__snowhaloSyncState = (next) => {
    if (!next || typeof next !== 'object') return;
    shState = { ...shState, ...next };
    window.__snowhaloMarkdownMenu = shState.markdownMenu !== false;
    if (typeof shState.chineseLocalization === 'boolean') {
      globalThis.__shI18nEnabled = shState.chineseLocalization;
    }
    document.documentElement.classList.toggle('sh-hide-voice', shState.hideVoiceButtons !== false);
    syncFetchHook();
    renderAllButtons();
  };

  // Markdown file right-click Explorer reveal menu
  const menuId = 'snowhalo-ctx-menu';
  const closeMdMenu = () => { document.getElementById(menuId)?.remove(); };
  const stripLineSuffix = (p) => p.replace(/(?:#L\d+(?:-L?\d+)?|:\d+(?::\d+)?)$/i, '');
  const isDirectWinPath = (s) => /^[A-Za-z]:[\\/]/.test(s) || /^\\\\[^\\/\s]+[\\/]/.test(s);

  const toLocalWindowsPath = (raw) => {
    if (typeof raw !== 'string') return '';
    const s = raw.trim().replace(/^["']|["']$/g, '');
    if (!s || s.length > 1024) return '';

    if (s.includes('://')) {
      let u;
      try { u = new URL(s); } catch (_) { return ''; }
      if (u.protocol !== 'file:' && u.protocol !== 'vscode-file:') return '';
      const pathname = decodeURIComponent(u.pathname || '');
      if (/^\/[A-Za-z]:[\\/]/.test(pathname)) return stripLineSuffix(pathname.slice(1)).replace(/\//g, '\\');
      if (u.protocol === 'file:' && u.hostname && u.hostname !== 'localhost') {
        return stripLineSuffix(`\\\\${u.hostname}${pathname}`).replace(/\//g, '\\');
      }
      return '';
    }

    const plain = /^\/[A-Za-z]:[\\/]/.test(s) ? s.slice(1) : s;
    return isDirectWinPath(plain) ? stripLineSuffix(plain).replace(/\//g, '\\') : '';
  };

  const extractPath = (target) => {
    const start = target?.nodeType === 3 ? target.parentElement : target;
    if (!start || typeof start.closest !== 'function') return '';

    const linkOrPill = start.closest('[data-uri], a[href]');
    if (linkOrPill) {
      const p = toLocalWindowsPath(linkOrPill.getAttribute('data-uri') || linkOrPill.getAttribute('href'));
      if (p) return p;
    }

    const titled = start.closest('[title]');
    if (titled) {
      const p = toLocalWindowsPath(titled.getAttribute('title'));
      if (p) return p;
    }

    const sel = window.getSelection?.()?.toString();
    if (sel) {
      const p = toLocalWindowsPath(sel);
      if (p) return p;
    }

    const inlineNode = start.closest('code, a, span');
    return inlineNode ? toLocalWindowsPath(inlineNode.textContent) : '';
  };

  document.addEventListener('click', (e) => {
    closeMdMenu();
    const pop = document.getElementById('snowhalo-popover');
    if (pop && !pop.contains(e.target) && !openPopover?.anchor.contains(e.target)) closePopover();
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
    ensureStyle();

    const menu = document.createElement('div');
    menu.id = menuId;
    menu.className = `sh-popover${isLightTheme() ? ' is-light' : ''}`;
    menu.style.left = `${Math.min(e.clientX, window.innerWidth - 196)}px`;
    menu.style.top = `${Math.min(e.clientY, window.innerHeight - 92)}px`;
    menu.style.minWidth = '176px';
    menu.style.zIndex = '1000002';

    const mkItem = (label, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sh-opt';
      btn.innerHTML = `<span class="sh-opt-main"><strong>${label}</strong></span>`;
      btn.onclick = (ev) => { ev.stopPropagation(); closeMdMenu(); onClick(); };
      return btn;
    };
    menu.append(
      mkItem('在资源管理器中打开', () => sendCmd({ action: 'reveal', path: fsPath })),
      mkItem('复制路径', () => navigator.clipboard?.writeText(fsPath).catch(() => {}))
    );
    (document.body || document.documentElement).appendChild(menu);
  }, true);

  const hasNewFooter = (mutations) => {
    for (const m of mutations) {
      if (!m.addedNodes?.length) continue;
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.id === 'snowhalo-popover' || n.id === 'snowhalo-ctx-menu' || n.dataset?.shTools === '1') continue;
        if (n.classList?.contains('agy-composer-footer')) {
          if (!n.querySelector('[data-sh-tools="1"]')) return true;
          continue;
        }
        if (!n.firstElementChild) continue;
        const footers = n.getElementsByClassName?.('agy-composer-footer');
        if (!footers?.length) continue;
        for (let i = 0; i < footers.length; i++) {
          if (!footers[i].querySelector('[data-sh-tools="1"]')) return true;
        }
      }
    }
    return false;
  };

  const obs = new MutationObserver((mutations) => {
    if (syncTimer) return;
    if (hasNewFooter(mutations)) scheduleSync();
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });

  syncComposerControls();
  document.documentElement.classList.toggle('sh-hide-voice', shState.hideVoiceButtons !== false);
  sendCmd({ action: 'sync' });
  scheduleContextRefresh('', 900);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && shState.contextDisplay !== false) {
      scheduleContextRefresh('', 400);
    }
  });
})();
