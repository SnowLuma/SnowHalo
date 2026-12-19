(() => {
  const RUNTIME_MARKER = '/*__SNOWHALO_I18N_RUNTIME__*/';
  const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
  const DIALOG_FNS = [
    'showMessageBox', 'showMessageBoxSync',
    'showOpenDialog', 'showOpenDialogSync',
    'showSaveDialog', 'showSaveDialogSync'
  ];
  const DIALOG_TEXT_KEYS = ['title', 'message', 'detail', 'buttonLabel'];

  const SKIP_SCRIPT_RE = /\/(?:workers\/|prism|diff_worker|audio_processor|page_agent_bundle|page_facade_bundle)/i;

  function parseLoopbackUrl(rawUrl) {
    try {
      const u = new URL(rawUrl);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) {
        return u;
      }
    } catch (_) {}
    return null;
  }

  function isLoopbackUrl(rawUrl) {
    return parseLoopbackUrl(rawUrl) !== null;
  }

  function isLocalJsRequest(details, bridgePort) {
    if (!details || details.method !== 'GET' || details.resourceType !== 'script') return false;
    const u = parseLoopbackUrl(details.url);
    if (!u) return false;
    if (bridgePort > 0 && Number(u.port) === bridgePort) return false;
    if (u.pathname === '/bundle') return false;
    if (SKIP_SCRIPT_RE.test(u.pathname)) return false;
    return /\.(?:m?js)$/i.test(u.pathname);
  }

  function allowOriginInCsp(csp, origin) {
    if (typeof csp !== 'string' || !csp || csp.includes(origin)) return csp;
    if (/\bscript-src\b/i.test(csp)) {
      return csp.replace(/\bscript-src\b([^;]*)/i, (_, rest) => `script-src${rest} ${origin}`);
    }
    const def = csp.match(/\bdefault-src\b([^;]*)/i);
    return def ? `${csp}; script-src${def[1]} ${origin}` : csp;
  }

  function buildBrowserPrelude(coreSrc, dictJsonText) {
    return `;if(!globalThis.__shI18nJsxHooked){globalThis.__SH_I18N_DICT__=${dictJsonText};${coreSrc}}\n`;
  }

  function fetchLoopbackText(http, https, zlib, targetUrl) {
    return new Promise((resolve, reject) => {
      const parsed = new URL(targetUrl);
      const isHttps = parsed.protocol === 'https:';
      const client = isHttps ? https : http;
      const req = client.get(parsed, isHttps ? { rejectUnauthorized: false, agent: false } : { agent: false }, (res) => {
        if ((res.statusCode || 0) >= 400) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            let buf = Buffer.concat(chunks);
            const enc = String(res.headers['content-encoding'] || '').toLowerCase();
            if (enc === 'gzip') buf = zlib.gunzipSync(buf);
            else if (enc === 'deflate') buf = zlib.inflateSync(buf);
            else if (enc === 'br') buf = zlib.brotliDecompressSync(buf);
            resolve(buf.toString('utf8'));
          } catch (e) {
            reject(e);
          }
        });
        res.on('error', reject);
      });
      req.on('error', reject);
      req.setTimeout(10000, () => req.destroy(new Error('timeout')));
    });
  }

  function createLocalizationBridge({ electron, fs, path, crypto, http, https, zlib, assetsDir, dataDir, isEnabled }) {
    const corePath = path.join(assetsDir, 'i18n-core.js');
    const dictPath = path.join(assetsDir, 'i18n-zh-cn.json');
    const patcherPath = path.join(assetsDir, 'jsx-ast-patcher.cjs');
    const cacheDir = path.join(dataDir, 'i18n-cache');

    let cachedCoreSrc = '';
    let cachedPrelude = '';
    let cachedTranslator = null;
    let dictMtimeMs = -1;
    let dictDirty = true;
    let dictWatched = false;
    let patcherFn = null;

    const watchAssets = () => {
      if (dictWatched) return;
      dictWatched = true;
      try {
        const watcher = fs.watch(assetsDir, (_event, fileName) => {
          if (!fileName || fileName === 'i18n-zh-cn.json' || fileName === 'i18n-core.js') {
            dictDirty = true;
            if (fileName === 'i18n-core.js') cachedCoreSrc = '';
          }
        });
        watcher.unref?.();
      } catch (_) {}
    };

    const ensureResources = () => {
      if (!dictDirty && cachedTranslator) return;
      watchAssets();
      try {
        if (!cachedCoreSrc) cachedCoreSrc = fs.readFileSync(corePath, 'utf8');
        const st = fs.statSync(dictPath);
        if (st.mtimeMs === dictMtimeMs && cachedTranslator) {
          dictDirty = false;
          return;
        }
        dictMtimeMs = st.mtimeMs;
        dictDirty = false;
        const dictText = fs.readFileSync(dictPath, 'utf8');
        cachedTranslator = require(corePath).createTranslator(JSON.parse(dictText));
        cachedPrelude = buildBrowserPrelude(cachedCoreSrc, dictText);
      } catch (_) {}
    };

    const translate = (text, scope) => {
      ensureResources();
      return cachedTranslator ? cachedTranslator(text, scope) : text;
    };

    const getPatcher = () => {
      if (patcherFn) return patcherFn;
      try {
        const mod = require(patcherPath);
        if (typeof mod?.patchReactJsxBundle === 'function') patcherFn = mod;
      } catch (_) {}
      return patcherFn;
    };

    let electronWrapped = false;
    const translateMenuTemplate = (items) => {
      if (!Array.isArray(items)) return items;
      return items.map((item) => {
        if (!item || typeof item !== 'object') return item;
        const next = { ...item };
        if (typeof next.label === 'string') {
          const origLabel = next.label;
          const translated = translate(origLabel, 'menu');
          if (translated !== origLabel) {
            next.label = translated;
            if (typeof next.click === 'function') {
              const origClick = next.click;
              next.click = (mi, bw, ev) =>
                origClick(mi ? Object.assign(Object.create(mi), { label: origLabel }) : mi, bw, ev);
            }
          }
        }
        if (Array.isArray(next.submenu)) next.submenu = translateMenuTemplate(next.submenu);
        return next;
      });
    };

    const translateExistingMenu = (menu) => {
      if (!menu || !Array.isArray(menu.items)) return false;
      let changed = false;
      for (const item of menu.items) {
        if (!item) continue;
        // updater_1.updateActions keys off menuItem.label for check-for-updates
        if (typeof item.label === 'string' && item.id !== 'check-for-updates') {
          const nextLabel = translate(item.label, 'menu');
          if (nextLabel !== item.label) {
            try {
              item.label = nextLabel;
              changed = true;
            } catch (_) {}
          }
        }
        if (item.submenu && translateExistingMenu(item.submenu)) changed = true;
      }
      return changed;
    };

    const installElectronHooks = () => {
      if (electronWrapped || !isEnabled()) return;
      electronWrapped = true;
      const { Menu, dialog } = electron;

      if (Menu?.buildFromTemplate) {
        const origBuild = Menu.buildFromTemplate.bind(Menu);
        Menu.buildFromTemplate = (tpl) => origBuild(isEnabled() ? translateMenuTemplate(tpl) : tpl);
      }
      if (Menu?.setApplicationMenu) {
        const origSetMenu = Menu.setApplicationMenu.bind(Menu);
        Menu.setApplicationMenu = (menu) => {
          if (isEnabled() && menu) translateExistingMenu(menu);
          return origSetMenu(menu);
        };
      }
      try {
        const appMenu = Menu?.getApplicationMenu?.();
        if (appMenu && translateExistingMenu(appMenu)) Menu.setApplicationMenu(appMenu);
      } catch (_) {}

      if (!dialog) return;
      const isDialogOptions = (arg) =>
        arg && typeof arg === 'object' && !Array.isArray(arg) && !('webContents' in arg) &&
        ('message' in arg || 'title' in arg || 'buttons' in arg || 'properties' in arg || 'filters' in arg);

      const wrapDialogOpts = (opts) => {
        const next = { ...opts };
        for (const key of DIALOG_TEXT_KEYS) {
          if (typeof next[key] === 'string') next[key] = translate(next[key], 'dialog');
        }
        if (Array.isArray(next.buttons)) {
          next.buttons = next.buttons.map((b) => (typeof b === 'string' ? translate(b, 'dialog') : b));
        }
        return next;
      };

      for (const fnName of DIALOG_FNS) {
        if (typeof dialog[fnName] !== 'function') continue;
        const orig = dialog[fnName].bind(dialog);
        dialog[fnName] = (...args) =>
          orig(...(isEnabled() ? args.map((a) => (isDialogOptions(a) ? wrapDialogOpts(a) : a)) : args));
      }
      if (typeof dialog.showErrorBox === 'function') {
        const origErr = dialog.showErrorBox.bind(dialog);
        dialog.showErrorBox = (title, content) =>
          origErr(isEnabled() ? translate(title, 'dialog') : title, isEnabled() ? translate(content, 'dialog') : content);
      }
    };

    let serverPort = 0;
    let serverPromise = null;
    const memoryPatched = new Map();
    const urlCache = new Map();

    const splitPatched = (code) => {
      const idx = code.indexOf(RUNTIME_MARKER);
      if (idx === -1) return { patched: false, code };
      return {
        patched: true,
        head: code.slice(0, idx),
        tail: code.slice(idx + RUNTIME_MARKER.length)
      };
    };

    const getOrPatchByUrl = async (targetUrl) => {
      let entry = urlCache.get(targetUrl);
      if (!entry) {
        const raw = await fetchLoopbackText(http, https, zlib, targetUrl);
        const hash = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');

        entry = memoryPatched.get(hash);
        if (!entry) {
          const cacheFile = path.join(cacheDir, `${hash}.v2.js`);
          try {
            if (fs.existsSync(cacheFile)) {
              entry = splitPatched(fs.readFileSync(cacheFile, 'utf8'));
            }
          } catch (_) {}

          if (!entry) {
            const patcher = getPatcher();
            const res = patcher ? patcher.patchReactJsxBundle(raw) : { patched: false, code: raw };
            const code = res.patched ? res.code : raw;
            entry = res.patched ? splitPatched(code) : { patched: false, code };
            try {
              fs.mkdirSync(cacheDir, { recursive: true });
              const tmp = `${cacheFile}.tmp.${process.pid}`;
              fs.writeFileSync(tmp, code, 'utf8');
              fs.renameSync(tmp, cacheFile);
            } catch (_) {}
          }
          if (memoryPatched.size >= 16) memoryPatched.delete(memoryPatched.keys().next().value);
          memoryPatched.set(hash, entry);
        }
        if (urlCache.size >= 16) urlCache.delete(urlCache.keys().next().value);
        urlCache.set(targetUrl, entry);
      }

      if (!entry.patched) return entry.code;
      if (!isEnabled()) return entry.head + entry.tail;
      ensureResources();
      return entry.head + cachedPrelude + entry.tail;
    };

    const ensureServer = () => {
      if (serverPort > 0) return Promise.resolve(serverPort);
      if (serverPromise) return serverPromise;

      serverPromise = new Promise((resolve) => {
        const server = http.createServer(async (req, res) => {
          try {
            const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
            if (reqUrl.pathname !== '/bundle') {
              res.writeHead(404);
              res.end('Not found');
              return;
            }
            const targetUrl = reqUrl.searchParams.get('u') || '';
            if (!isLoopbackUrl(targetUrl)) {
              res.writeHead(403);
              res.end('Forbidden');
              return;
            }
            const body = await getOrPatchByUrl(targetUrl);
            res.writeHead(200, {
              'Content-Type': 'application/javascript; charset=utf-8',
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'no-store'
            });
            res.end(body);
          } catch (err) {
            res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end(String(err?.message || 'bad gateway'));
          }
        });
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          serverPort = addr && typeof addr === 'object' ? addr.port : 0;
          resolve(serverPort);
        });
        server.on('error', () => resolve(0));
      });
      return serverPromise;
    };

    const attachSession = (ses) => {
      if (!ses || ses.__shI18nSessionWired) return;
      ses.__shI18nSessionWired = true;

      const filter = {
        urls: [
          'https://127.0.0.1/*',
          'https://localhost/*',
          'http://127.0.0.1/*',
          'http://localhost/*'
        ]
      };
      const redirectResult = (port, url) => ({
        redirectURL: `http://127.0.0.1:${port}/bundle?u=${encodeURIComponent(url)}`
      });

      ses.webRequest?.onBeforeRequest?.(filter, (details, callback) => {
        if (!isEnabled() || !isLocalJsRequest(details, serverPort)) return callback({});
        if (serverPort > 0) return callback(redirectResult(serverPort, details.url));
        ensureServer()
          .then((port) => callback(port > 0 && isEnabled() ? redirectResult(port, details.url) : {}))
          .catch(() => callback({}));
      });

      ses.webRequest?.onHeadersReceived?.(filter, (details, callback) => {
        const isDoc = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
        if (!isEnabled() || serverPort <= 0 || !isDoc || !details.responseHeaders) return callback({});
        const origin = `http://127.0.0.1:${serverPort}`;
        const headers = { ...details.responseHeaders };
        let modified = false;
        for (const key of Object.keys(headers)) {
          if (key.toLowerCase() === 'content-security-policy' && Array.isArray(headers[key])) {
            headers[key] = headers[key].map((v) => allowOriginInCsp(v, origin));
            modified = true;
          }
        }
        callback(modified ? { responseHeaders: headers } : {});
      });
    };

    const syncState = new WeakMap();
    const clearSyncTimer = (st) => {
      if (st?.timer) {
        clearTimeout(st.timer);
        st.timer = null;
      }
    };
    const scheduleSync = (wc, delayMs) => {
      let state = syncState.get(wc);
      if (!state) {
        state = { reloads: 0, targetState: null, retries: 0, timer: null };
        syncState.set(wc, state);
      }
      clearSyncTimer(state);
      state.retries += 1;
      state.timer = setTimeout(() => {
        state.timer = null;
        syncWebContents(wc, isEnabled());
      }, delayMs);
    };

    const syncWebContents = (wc, wantEnabled) => {
      if (!wc || wc.isDestroyed?.()) return;
      const url = wc.getURL?.() || '';
      if (!isLoopbackUrl(url)) return;

      if (wantEnabled && wc.session) attachSession(wc.session);

      if (wc.isLoadingMainFrame?.()) {
        let state = syncState.get(wc);
        if (!state) {
          state = { reloads: 0, targetState: null, retries: 0, timer: null, waitLoad: false };
          syncState.set(wc, state);
        }
        if (!state.waitLoad) {
          state.waitLoad = true;
          const onDone = () => {
            state.waitLoad = false;
            wc.removeListener?.('did-finish-load', onDone);
            wc.removeListener?.('did-fail-load', onDone);
            syncWebContents(wc, isEnabled());
          };
          wc.once?.('did-finish-load', onDone);
          wc.once?.('did-fail-load', onDone);
        }
        return;
      }

      wc.executeJavaScript(
        `(() => ({
          hooked: !!globalThis.__shI18nJsxHooked,
          enabled: globalThis.__shI18nEnabled !== false,
          hasToken: !!(window.localStorage && window.localStorage.getItem('agy_session_csrf_token')),
          hasHashT: /(?:^|[#&])t=/.test(location.hash)
        }))()`,
        true
      ).then(async (st) => {
        if (!st || wc.isDestroyed?.()) return;
        const needsReload = (wantEnabled && !st.hooked) || (!wantEnabled && st.hooked && st.enabled);
        let state = syncState.get(wc);
        if (!needsReload) {
          clearSyncTimer(state);
          syncState.delete(wc);
          return;
        }
        if (!state) {
          state = { reloads: 0, targetState: null, retries: 0, timer: null };
          syncState.set(wc, state);
        }
        if (wantEnabled && (st.hasHashT || !st.hasToken)) {
          if (state.retries < 30) scheduleSync(wc, st.hasHashT ? 1000 : 500);
          return;
        }

        const targetState = wantEnabled ? 'on' : 'off';
        if (state.targetState !== targetState) {
          state.targetState = targetState;
          state.reloads = 0;
        }
        if (state.reloads >= 2) return;

        if (wantEnabled && serverPort <= 0) {
          const port = await ensureServer();
          if (port <= 0 || wc.isDestroyed?.() || !isEnabled()) return;
        }

        clearSyncTimer(state);
        state.reloads += 1;
        state.retries = 0;
        wc.reloadIgnoringCache();
      }).catch(() => {});
    };

    const attachWebContents = (wc) => {
      if (!wc || wc.isDestroyed?.() || !isEnabled()) return;
      if (isLoopbackUrl(wc.getURL?.() || '') && wc.session) {
        attachSession(wc.session);
      }
      syncWebContents(wc, isEnabled());
    };

    const sync = () => {
      const enabled = isEnabled();
      if (!enabled) {
        for (const wc of electron.webContents.getAllWebContents()) syncWebContents(wc, false);
        return;
      }
      attachSession(electron.session?.defaultSession);
      installElectronHooks();
      void ensureServer().then((port) => {
        if (port <= 0 || !isEnabled()) return;
        for (const wc of electron.webContents.getAllWebContents()) attachWebContents(wc);
      });
    };

    return { sync, attachWebContents };
  }

  module.exports = { createLocalizationBridge };
})();
