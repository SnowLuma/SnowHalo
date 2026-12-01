(() => {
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
    const contextCachePath = path.join(dataDir, 'context-cache.json');
    const assetsDir = globalThis.__snowhaloAssetsDir || path.join(__dirname || process.cwd(), 'resources', 'shell');

    let cachedBundle = '';
    let cacheFlushTimer = null;
    let memoryCache = null;

    const readJsonSafe = (p) => {
      if (!p) return {};
      try {
        return JSON.parse(fs.readFileSync(p, 'utf8'));
      } catch (_) {
        return {};
      }
    };

    const writeJsonSafe = (p, obj) => {
      try {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        const tmp = `${p}.tmp.${process.pid}`;
        fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
        fs.renameSync(tmp, p);
      } catch (_) {}
    };

    const loadPageBundle = () => {
      if (cachedBundle) return cachedBundle;
      try {
        const css = fs.readFileSync(path.join(assetsDir, 'page-overlay.css'), 'utf8');
        const js = fs.readFileSync(path.join(assetsDir, 'page-overlay.js'), 'utf8');
        cachedBundle = `window.__SNOWHALO_CSS__=${JSON.stringify(css)};\n${js}`;
      } catch (_) {}
      return cachedBundle;
    };

    const readState = () => {
      const pcfg = readJsonSafe(proxyConfigPath);
      const gcfg = readJsonSafe(geminiConfigPath);
      const us = gcfg.userSettings && typeof gcfg.userSettings === 'object' ? gcfg.userSettings : {};
      const ext = pcfg.extensions && typeof pcfg.extensions === 'object' ? pcfg.extensions : {};

      const unrestrictedProxy = pcfg.unrestricted_sandbox !== false;
      const enableTerminal = us.enableTerminalSandbox !== undefined ? !!us.enableTerminalSandbox : true;
      const preset = typeof us.permissionPreset === 'string' && us.permissionPreset
        ? us.permissionPreset
        : 'AGENT_PERMISSION_PRESET_DEFAULT';
      const effectiveLevel = unrestrictedProxy && !enableTerminal && preset === 'AGENT_PERMISSION_PRESET_TURBO'
        ? 'SNOWHALO_UNRESTRICTED'
        : preset;

      return {
        effectiveLevel,
        markdownMenu: typeof globalThis.__snowhaloMarkdownMenu === 'boolean'
          ? globalThis.__snowhaloMarkdownMenu
          : ext.markdown_context_menu !== false,
        contextDisplay: typeof globalThis.__snowhaloContextDisplay === 'boolean'
          ? globalThis.__snowhaloContextDisplay
          : ext.context_display !== false
      };
    };

    const isInjectableUrl = (u) => !!u && !u.startsWith('data:') && !u.startsWith('devtools:') && !u.startsWith('about:');

    const pushState = (targetWc) => {
      const js = `window.__snowhaloSyncState && window.__snowhaloSyncState(${JSON.stringify(readState())});`;
      const targets = targetWc ? [targetWc] : webContents.getAllWebContents();
      for (const wc of targets) {
        if (!wc || wc.isDestroyed() || !isInjectableUrl(wc.getURL?.())) continue;
        wc.executeJavaScript(js, true).catch(() => {});
      }
    };
    globalThis.__snowhaloPushState = pushState;

    const applySandboxPreset = (msg) => {
      const gcfg = readJsonSafe(geminiConfigPath);
      const us = gcfg.userSettings && typeof gcfg.userSettings === 'object' ? gcfg.userSettings : {};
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
        const st = fs.statSync(target);
        if (st.isDirectory()) shell.openPath(target).catch(() => {});
        else shell.showItemInFolder(target);
      } catch (_) {
        const parent = path.dirname(target);
        try {
          if (fs.statSync(parent).isDirectory()) shell.openPath(parent).catch(() => {});
        } catch (_) {}
      }
    };

    const flushContextCacheAsync = async () => {
      if (!memoryCache) return;
      try {
        await fs.promises.mkdir(path.dirname(contextCachePath), { recursive: true });
        const entries = Object.entries(memoryCache)
          .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
          .slice(0, 30);
        memoryCache = Object.fromEntries(entries);
        const tmp = `${contextCachePath}.tmp.${process.pid}`;
        await fs.promises.writeFile(tmp, JSON.stringify(memoryCache, null, 2), 'utf8');
        await fs.promises.rename(tmp, contextCachePath);
      } catch (_) {}
    };

    const saveContextCache = (msg) => {
      if (!msg?.cascadeId) return;
      memoryCache ??= readJsonSafe(contextCachePath);
      memoryCache[msg.cascadeId] = {
        used: Number(msg.used || 0),
        max: Number(msg.max || 0),
        model: typeof msg.model === 'string' ? msg.model : '',
        title: typeof msg.title === 'string' ? msg.title : '',
        updatedAt: Date.now()
      };
      if (cacheFlushTimer) return;
      cacheFlushTimer = setTimeout(() => {
        cacheFlushTimer = null;
        void flushContextCacheAsync();
      }, 1500);
    };

    const handleCommand = (wc, cmd) => {
      switch (cmd?.action) {
        case 'sync': pushState(wc); break;
        case 'set-sandbox': applySandboxPreset(cmd); break;
        case 'reveal':
        case 'open-explorer': revealPath(cmd.path); break;
        case 'context-usage': saveContextCache(cmd); break;
      }
    };

    const CMD_PREFIX = '__SNOWHALO__:';
    const attach = (wc) => {
      if (!wc || wc.isDestroyed() || wc.__snowhaloAttached) return;
      wc.__snowhaloAttached = true;

      const inject = () => {
        if (wc.isDestroyed() || !isInjectableUrl(wc.getURL?.())) return;
        const bundle = loadPageBundle();
        if (!bundle) return;
        wc.executeJavaScript(bundle, true).then(() => pushState(wc)).catch(() => {});
      };

      wc.on('did-finish-load', inject);
      wc.on('console-message', (_ev, _level, msg) => {
        if (typeof msg !== 'string' || !msg.startsWith(CMD_PREFIX)) return;
        try {
          handleCommand(wc, JSON.parse(msg.slice(CMD_PREFIX.length)));
        } catch (_) {}
      });

      if (!wc.isLoadingMainFrame?.()) inject();
    };

    webContents.getAllWebContents().forEach(attach);
    app.on('web-contents-created', (_ev, wc) => attach(wc));
  } catch (error) {
    try {
      const fs = process.getBuiltinModule('fs');
      const dir = process.env.SNOWHALO_DATA_DIR || `${process.env.LOCALAPPDATA}\\SnowHalo`;
      fs.mkdirSync(`${dir}\\logs`, { recursive: true });
      fs.appendFileSync(`${dir}\\logs\\webcontents.log`, `${error?.stack || error}\n`);
    } catch (_) {}
  }
})();
