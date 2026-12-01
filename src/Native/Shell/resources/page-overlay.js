(() => {
  if (window.__snowhaloPageWired) return;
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
  let shState = {
    effectiveLevel: 'SNOWHALO_UNRESTRICTED',
    markdownMenu: true,
    contextDisplay: true
  };
  let csrfToken = '';
  let lastCascadeId = '';
  let activeModelName = '';
  let activeModelMax = DEFAULT_MAX_CONTEXT;
  const modelMaxByName = new Map();
  const usageByCascade = new Map();
  const metaStateByCascade = new Map(); // cid -> { totalMeta, mtime, inFlight }
  const cachedSentKey = new Map();
  let summaryByCascade = {};
  let openPopover = null; // { kind: 'sandbox' | 'ctx', anchor: Element, cascadeId: string }
  let syncTimer = 0;
  let refreshTimer = 0;
  let pendingRefreshCid = '';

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
    const fromMeta = extractUsageFromMetadata(traj.generatorMetadata || payload.generatorMetadata);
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
              scheduleContextRefresh('', 300);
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
        const shouldParseJson = /(GetAllCascadeTrajectories|GetCascadeModelConfigData|GetUserStatus|GetCascadeTrajectoryGeneratorMetadata)/.test(url);
        const shouldBumpRefresh = !shouldParseJson && /(SendUserCascadeMessage|HandleCascadeUserInteraction|GetCascadeTrajectorySteps|StartCascade|GetCascadeTrajectory)/.test(url);

        if (shouldParseJson || shouldBumpRefresh) {
          p.then((resp) => {
            if (!resp || !resp.ok) return;
            if (shouldBumpRefresh) {
              scheduleContextRefresh(reqCid || lastCascadeId, 1600);
              return;
            }
            if (typeof resp.clone !== 'function') return;
            const ct = (resp.headers && resp.headers.get && resp.headers.get('content-type')) || '';
            if (!ct.includes('json')) return;
            resp.clone().json().then((json) => {
              if (!json || typeof json !== 'object') return;
              if (url.includes('GetAllCascadeTrajectories') && json.trajectorySummaries) {
                summaryByCascade = json.trajectorySummaries;
                scheduleContextRefresh('', 800);
              } else if (url.includes('GetCascadeModelConfigData') || url.includes('GetUserStatus')) {
                updateModelConfigs(json);
              } else if (url.includes('GetCascadeTrajectoryGeneratorMetadata') && reqCid) {
                if (inspectTrajectoryPayload(reqCid, json)) renderAllButtons();
              }
            }).catch(() => {});
          }).catch(() => {});
        }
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

  const refreshOneCascade = async (cid, force) => {
    if (!cid) return;
    let ms = metaStateByCascade.get(cid);
    if (!ms) {
      ms = { totalMeta: 0, mtime: '', inFlight: false };
      metaStateByCascade.set(cid, ms);
    }
    if (ms.inFlight) return;

    const sum = summaryByCascade[cid];
    const currentMtime = (sum && (sum.lastModifiedTime || sum.lastUserInputTime || String(sum.stepCount || ''))) || '';
    if (!force && ms.totalMeta > 0 && currentMtime && ms.mtime === currentMtime && usageByCascade.has(cid)) {
      return;
    }

    ms.inFlight = true;
    try {
      // Fast lightweight path once totalMeta has been discovered: only fetch the tail metadata (~2KB).
      if (ms.totalMeta > 0) {
        const offset = Math.max(0, ms.totalMeta - 2);
        const gmResp = await rpcCall('GetCascadeTrajectoryGeneratorMetadata', {
          cascadeId: cid,
          generatorMetadataOffset: offset,
          includeMessages: false
        });
        const list = Array.isArray(gmResp && gmResp.generatorMetadata) ? gmResp.generatorMetadata : [];
        const total = Number((gmResp && gmResp.numTotalGeneratorMetadata) || (offset + list.length));
        if (total > ms.totalMeta) {
          ms.totalMeta = total;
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
        } else {
          inspectTrajectoryPayload(cid, gmResp);
        }
        if (currentMtime) ms.mtime = currentMtime;
        return;
      }

      // One-time bootstrap to discover generatorMetadata length for an unseen cascadeId.
      const trajResp = await rpcCall('GetCascadeTrajectory', {
        cascadeId: cid,
        verbosity: 2,
        trajectoryVerbosity: 2
      });
      let ok = inspectTrajectoryPayload(cid, trajResp);
      const totalMeta = Number(trajResp && trajResp.numTotalGeneratorMetadata || 0);
      const loadedMeta = Array.isArray(trajResp?.trajectory?.generatorMetadata) ? trajResp.trajectory.generatorMetadata.length : 0;
      if (totalMeta > 0) ms.totalMeta = totalMeta;
      if ((!ok || totalMeta > loadedMeta) && totalMeta > 0) {
        try {
          const gmResp = await rpcCall('GetCascadeTrajectoryGeneratorMetadata', {
            cascadeId: cid,
            generatorMetadataOffset: Math.max(0, totalMeta - 4),
            includeMessages: false
          });
          inspectTrajectoryPayload(cid, gmResp);
        } catch (_) {}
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
        const summariesResp = await rpcCall('GetAllCascadeTrajectories', {});
        summaryByCascade = (summariesResp && summariesResp.trajectorySummaries) || {};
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

  const positionPopover = (pop, anchor) => {
    const rect = anchor.getBoundingClientRect();
    const pw = pop.offsetWidth || 240;
    const ph = pop.offsetHeight || 210;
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
    head.className = 'sh-pop-head is-flat';
    head.innerHTML = '<span>运行权限</span>';
    pop.appendChild(head);

    for (const lvl of LEVELS) {
      const active = shState.effectiveLevel === lvl.id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sh-opt' + (active ? ' is-active' : '');
      btn.title = lvl.desc;
      btn.innerHTML = `<span class="sh-opt-main"><strong>${lvl.label}</strong><small>${lvl.hint || lvl.desc}</small></span>${active ? '<svg class="sh-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>' : ''}`;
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
    void refreshContextUsage(cid || undefined, true);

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
      const sbSig = `${current.id}|${current.label}`;
      if (sbBtn.dataset.shSig !== sbSig) {
        sbBtn.dataset.shSig = sbSig;
        sbBtn.className = 'sh-sb-btn' + (current.id === 'SNOWHALO_UNRESTRICTED' ? ' is-unrestricted' : '');
        sbBtn.title = `SnowHalo 运行权限：${current.label}（点击切换）`;
        sbBtn.innerHTML = `<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg><span>${current.label}</span><svg width="10.5" height="10.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="opacity:.65"><polyline points="6 9 12 15 18 9"/></svg>`;
      }
    }

    if (ctxBtn) {
      const enabled = shState.contextDisplay !== false;
      if (!enabled) {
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
        const dashOffset = circ * (1 - Math.min(100, Math.max(0, info.pct)) / 100);
        ctxBtn.title = `模型上下文 ${info.pct}%（${info.subtitle}）`;
        ctxBtn.innerHTML = `<svg width="18" height="18" viewBox="0 0 20 20" style="transform:rotate(-90deg)"><circle cx="10" cy="10" r="${r}" fill="none" stroke="currentColor" stroke-opacity="0.2" stroke-width="2.2"/><circle cx="10" cy="10" r="${r}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${dashOffset.toFixed(2)}"/></svg>`;
      }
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
    syncTimer = 0;
    if (!location.protocol.startsWith('http')) return;
    ensureStyle();
    const footers = document.querySelectorAll('.agy-composer-footer');
    let mountedNew = false;
    footers.forEach((footer) => {
      if (!footer.querySelector('[data-sh-tools="1"]')) {
        mountToolsInFooter(footer);
        mountedNew = true;
      }
    });
    if (mountedNew) scheduleContextRefresh('', 300);
  };

  const scheduleSync = () => {
    if (syncTimer) return;
    syncTimer = setTimeout(syncComposerControls, 140);
  };

  window.__snowhaloSyncState = (next) => {
    if (next && typeof next === 'object') {
      shState = { ...shState, ...next };
      window.__snowhaloMarkdownMenu = shState.markdownMenu !== false;
      renderAllButtons();
    }
  };

  // Markdown file right-click Explorer reveal menu
  const menuId = 'snowhalo-ctx-menu';
  const closeMdMenu = () => { const m = document.getElementById(menuId); if (m) m.remove(); };

  const normalizePathCandidate = (raw) => {
    if (typeof raw !== 'string') return '';
    let s = raw.trim();
    if (!s || s.length > 1024) return '';

    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
      try { s = decodeURIComponent(s); } catch (_) {}
      const winInUri = s.match(/\/([A-Za-z]:[\\/][^?#"'<>|*\r\n]+)/);
      if (winInUri) {
        let p = winInUri[1].replace(/[),.;:'"]+$/, '');
        p = p.replace(/:\d+(?::\d+)?$/, '');
        return p.replace(/\//g, '\\');
      }
      const uncMatch = s.match(/^file:\/\/([^/\\][^?#]*)/i);
      if (uncMatch && uncMatch[1] && !uncMatch[1].startsWith('localhost/')) {
        let p = '\\\\' + uncMatch[1].split(/[?#]/)[0];
        p = p.replace(/#L\d+(?:-L?\d+)?$/i, '').replace(/:\d+(?::\d+)?$/, '');
        return p.replace(/\//g, '\\');
      }
      return '';
    }

    if (/^\/[A-Za-z]:[\\/]/.test(s)) s = s.slice(1);
    const m = s.match(/([A-Za-z]:[\\/][^<>:"|?*\r\n]+|\\\\[^\\/\s]+[\\/][^<>:"|?*\r\n]+)/);
    if (!m) return '';
    let p = m[1].trim().replace(/[),.;:'"]+$/, '');
    p = p.replace(/#L\d+(?:-L?\d+)?$/i, '').replace(/:\d+(?::\d+)?$/, '');
    return p.replace(/\//g, '\\');
  };

  const extractFromObj = (obj, depth = 0, seen = new Set()) => {
    if (!obj || typeof obj !== 'object' || depth > 3 || seen.has(obj)) return '';
    seen.add(obj);
    const keys = ['fsPath', 'href', 'url', 'uri', 'path', 'filePath', 'fullPath', 'targetPath', 'dataPath', 'fileUri', 'fileUrl', 'linkUrl', 'targetUri', 'documentUri', 'dataHref', 'tooltip', 'title'];
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === 'string') {
        const p = normalizePathCandidate(v);
        if (p) return p;
      } else if (v && typeof v === 'object' && depth < 3) {
        const p = extractFromObj(v, depth + 1, seen);
        if (p) return p;
      }
    }
    for (const sub of ['properties', 'node', 'file', 'resource', 'target', 'item', 'data']) {
      if (obj[sub] && typeof obj[sub] === 'object') {
        const p = extractFromObj(obj[sub], depth + 1, seen);
        if (p) return p;
      }
    }
    return '';
  };

  const extractPath = (target) => {
    const start = target && target.nodeType === 3 ? target.parentElement : target;
    const attrNames = ['href', 'data-href', 'data-uri', 'data-url', 'data-path', 'data-file-path', 'data-tooltip', 'title', 'aria-label'];

    let cur = start;
    for (let step = 0; cur && step < 6; step++, cur = cur.parentElement) {
      if (typeof cur.getAttribute === 'function') {
        for (const attr of attrNames) {
          const val = cur.getAttribute(attr);
          if (val) {
            const p = normalizePathCandidate(val);
            if (p) return p;
          }
        }
      }
      try {
        for (const k of Object.keys(cur)) {
          if (k.startsWith('__reactProps$')) {
            const p = extractFromObj(cur[k]);
            if (p) return p;
          }
        }
      } catch (_) {}
    }

    try {
      let el = start;
      for (let step = 0; el && step < 5; step++, el = el.parentElement) {
        const fk = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
        if (!fk) continue;
        let f = el[fk];
        for (let d = 0; f && d < 14; d++, f = f.return) {
          const p = extractFromObj(f.memoizedProps);
          if (p) return p;
        }
      }
    } catch (_) {}

    const sel = (window.getSelection?.()?.toString() || '').trim();
    if (sel) {
      const p = normalizePathCandidate(sel);
      if (p) return p;
    }
    const cand = (start?.closest?.('code, a, span, p, li, td')?.textContent || '').trim();
    return normalizePathCandidate(cand);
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
    ensureStyle();
    const menu = document.createElement('div');
    menu.id = menuId;
    menu.className = 'sh-popover' + (isLightTheme() ? ' is-light' : '');
    Object.assign(menu.style, {
      left: Math.min(e.clientX, window.innerWidth - 196) + 'px',
      top: Math.min(e.clientY, window.innerHeight - 92) + 'px',
      minWidth: '176px',
      zIndex: '1000002'
    });
    const mkItem = (label, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sh-opt';
      btn.innerHTML = `<span class="sh-opt-main"><strong>${label}</strong></span>`;
      btn.onclick = (ev) => { ev.stopPropagation(); closeMdMenu(); onClick(); };
      return btn;
    };
    menu.appendChild(mkItem('在资源管理器中打开', () => console.debug('__SNOWHALO_REVEAL__:' + fsPath)));
    menu.appendChild(mkItem('复制路径', () => navigator.clipboard?.writeText(fsPath).catch(() => {})));
    (document.body || document.documentElement).appendChild(menu);
  }, true);

  if (location.protocol.startsWith('http')) {
    const hasRelevantAddedNode = (mutations) => {
      for (const m of mutations) {
        if (!m.addedNodes || m.addedNodes.length === 0) continue;
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          const el = n;
          if (el.id === 'snowhalo-popover' || el.id === 'snowhalo-ctx-menu' || el.dataset?.shTools === '1') continue;
          if (el.closest && el.closest('[data-sh-tools="1"]')) continue;
          if (el.classList?.contains('agy-composer-footer') || el.querySelector?.('.agy-composer-footer:not(:has([data-sh-tools="1"]))')) {
            return true;
          }
        }
      }
      return false;
    };

    const obs = new MutationObserver((mutations) => {
      if (hasRelevantAddedNode(mutations)) scheduleSync();
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });

    syncComposerControls();
    sendCmd({ action: 'sync' });
    scheduleContextRefresh('', 900);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && shState.contextDisplay !== false) {
        scheduleContextRefresh('', 400);
      }
    });
  }
})();
