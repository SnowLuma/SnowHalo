(() => {
  try {
    if (globalThis.__snowhaloWebContentsWired) return;
    globalThis.__snowhaloWebContentsWired = true;

    const nodeRequire = process.getBuiltinModule('module').createRequire(process.execPath);
    const electron = nodeRequire('electron');
    const { app, session, shell, webContents } = electron;
    const fs = process.getBuiltinModule('fs');
    const path = process.getBuiltinModule('path');
    const os = process.getBuiltinModule('os');
    const crypto = process.getBuiltinModule('crypto');
    const http = process.getBuiltinModule('http');
    const https = process.getBuiltinModule('https');
    const zlib = process.getBuiltinModule('zlib');

    const dataDir = process.env.SNOWHALO_DATA_DIR || path.join(process.env.LOCALAPPDATA || '', 'SnowHalo');
    const proxyConfigPath = process.env.SNOWHALO_CONFIG_PATH || path.join(dataDir, 'proxy-config.json');
    const geminiConfigPath = path.join(os.homedir(), '.gemini', 'config', 'config.json');
    const assetsDir = globalThis.__snowhaloAssetsDir || path.join(__dirname || process.cwd(), 'resources', 'shell');

    let cachedBundle = '';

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

    let cachedChineseEnabled = false;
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
      cachedChineseEnabled = typeof globalThis.__snowhaloChineseLocalization === 'boolean'
        ? globalThis.__snowhaloChineseLocalization
        : ext.chinese_localization === true;

      return {
        effectiveLevel,
        markdownMenu: typeof globalThis.__snowhaloMarkdownMenu === 'boolean'
          ? globalThis.__snowhaloMarkdownMenu
          : ext.markdown_context_menu !== false,
        contextDisplay: typeof globalThis.__snowhaloContextDisplay === 'boolean'
          ? globalThis.__snowhaloContextDisplay
          : ext.context_display !== false,
        hideVoiceButtons: typeof globalThis.__snowhaloHideVoice === 'boolean'
          ? globalThis.__snowhaloHideVoice
          : ext.hide_voice_buttons !== false,
        chineseLocalization: cachedChineseEnabled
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
      fs.promises.stat(target).then(
        (st) => (st.isDirectory() ? shell.openPath(target).catch(() => {}) : shell.showItemInFolder(target)),
        () => {
          const parent = path.dirname(target);
          fs.promises.stat(parent).then(
            (pst) => { if (pst.isDirectory()) shell.openPath(parent).catch(() => {}); },
            () => {}
          );
        }
      );
    };

    const handleCommand = (wc, cmd) => {
      switch (cmd?.action) {
        case 'sync': pushState(wc); break;
        case 'set-sandbox': applySandboxPreset(cmd); break;
        case 'reveal': revealPath(cmd.path); break;
      }
    };

    const CMD_PREFIX = '__SNOWHALO__:';
    const attach = (wc) => {
      if (!wc || wc.isDestroyed() || wc.__snowhaloAttached) return;
      wc.__snowhaloAttached = true;

      const inject = () => {
        if (wc.isDestroyed() || !isInjectableUrl(wc.getURL?.())) return;
        i18nBridge?.attachWebContents?.(wc);
        const bundle = loadPageBundle();
        if (!bundle) return;
        wc.executeJavaScript(bundle, true).then(() => pushState(wc)).catch(() => {});
      };

      wc.on('did-finish-load', inject);
      wc.on('console-message', (...args) => {
        const msg = typeof args[0]?.message === 'string' ? args[0].message : args[2];
        if (typeof msg !== 'string' || !msg.startsWith(CMD_PREFIX)) return;
        try {
          handleCommand(wc, JSON.parse(msg.slice(CMD_PREFIX.length)));
        } catch (_) {}
      });

      if (!wc.isLoadingMainFrame?.()) inject();
    };

    const buildElectronProxyConfig = () => {
      const pcfg = readJsonSafe(proxyConfigPath);
      const p = pcfg.proxy && typeof pcfg.proxy === 'object' ? pcfg.proxy : {};
      const routing = pcfg.proxy_rules?.routing && typeof pcfg.proxy_rules.routing === 'object'
        ? pcfg.proxy_rules.routing : {};
      if (!p.enabled || !p.host || !p.port) return { mode: 'direct' };

      const hostStr = String(p.host).includes(':') && !String(p.host).startsWith('[')
        ? `[${p.host}]` : String(p.host);
      const proxyRules = `${p.type === 'socks5' ? 'socks5' : 'http'}://${hostStr}:${p.port}`;

      const bypassParts = ['<local>', 'localhost', '127.0.0.1', '[::1]'];
      if (routing.use_default_private !== false) {
        bypassParts.push('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16');
      }
      return { mode: 'fixed_servers', proxyRules, proxyBypassRules: bypassParts.join(';') };
    };

    let lastProxyCfg = buildElectronProxyConfig();
    let lastProxyKey = JSON.stringify(lastProxyCfg);
    let hasRuntimeProxyOverride = false;

    const applyProxyToSession = async (ses, proxyCfg) => {
      if (!ses?.setProxy) return;
      await ses.setProxy(proxyCfg).catch(() => {});
    };

    const applyElectronProxy = async () => {
      try {
        const proxyCfg = buildElectronProxyConfig();
        const nextKey = JSON.stringify(proxyCfg);
        if (nextKey === lastProxyKey) return;
        lastProxyCfg = proxyCfg;
        lastProxyKey = nextKey;
        hasRuntimeProxyOverride = true;
        const targets = new Set();
        if (session?.defaultSession) targets.add(session.defaultSession);
        for (const wc of webContents.getAllWebContents()) {
          if (wc && !wc.isDestroyed() && wc.session) targets.add(wc.session);
        }
        await Promise.all([...targets].map((ses) => applyProxyToSession(ses, proxyCfg)));
      } catch (_) {}
    };
    globalThis.__snowhaloApplyProxy = applyElectronProxy;

    readState();

    let i18nBridge = null;
    try {
      const bridgeMod = nodeRequire(path.join(assetsDir, 'jsx-i18n-bridge.js'));
      if (typeof bridgeMod?.createLocalizationBridge === 'function') {
        i18nBridge = bridgeMod.createLocalizationBridge({
          electron,
          fs,
          path,
          crypto,
          http,
          https,
          zlib,
          assetsDir,
          dataDir,
          isEnabled: () => cachedChineseEnabled
        });
      }
    } catch (_) {}

    globalThis.__snowhaloSyncLocalization = () => {
      if (typeof globalThis.__snowhaloChineseLocalization === 'boolean') {
        cachedChineseEnabled = globalThis.__snowhaloChineseLocalization;
      }
      try { i18nBridge?.sync?.(); } catch (_) {}
    };

    app.on('session-created', (ses) => {
      if (hasRuntimeProxyOverride) {
        void applyProxyToSession(ses, lastProxyCfg);
      }
    });

    globalThis.__snowhaloSyncLocalization();
    webContents.getAllWebContents().forEach(attach);
    app.on('web-contents-created', (_ev, wc) => attach(wc));
  } catch (_) {}
})();
