import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { send, subscribe, windowAction } from './bridge';
import { AccountsPage } from './components/AccountsPage';
import { AppTab } from './components/AppTab';
import { ExtensionsPage } from './components/ExtensionsPage';
import { NetworkPage } from './components/NetworkPage';
import { OverviewPage } from './components/OverviewPage';
import { PreferencesPage } from './components/PreferencesPage';
import { ProcessesPage } from './components/ProcessesPage';
import { SandboxTab } from './components/SandboxTab';
import { TitleBar } from './components/TitleBar';
import { ExportAccountSubPage, ImportAccountSubPage, RenameAccountSubPage } from './components/accounts/AccountSubPages';
import { ActionButton } from './components/common/ActionButton';
import { ProxyConfigSubPage, type ProxySubKind } from './components/proxy/ProxySubPages';
import type {
  AccountSummary,
  Appearance,
  CodeSandboxSettings,
  GoogleAvailabilityResult,
  NetworkTraceResult,
  Preferences,
  ProxyProbeResult,
  Running,
  SandboxStatus,
  ShortcutStatus,
  SnowHaloProxyConfig,
  State,
  UpdateRelease
} from './model';
import { useOperations } from './operations';

type Tab = 'overview' | 'app' | 'accounts' | 'processes' | 'network' | 'sandbox' | 'extensions';
const PROTOCOL_TABS: Record<string, Tab> = {
  app: 'app',
  accounts: 'accounts',
  processes: 'processes',
  network: 'network',
  proxy: 'network',
  sandbox: 'sandbox',
  extensions: 'extensions'
};

type SubRoute =
  | null
  | { kind: ProxySubKind }
  | { kind: 'account-import' }
  | { kind: 'account-export'; email: string; json: string }
  | { kind: 'account-rename'; account: AccountSummary };

export function App() {
  const [state, setState] = useState<State | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [subRoute, setSubRoute] = useState<SubRoute>(null);
  const [loadError, setLoadError] = useState('');
  const [toast, setToast] = useState<{ message: string; error?: boolean } | null>(null);
  const [diag, setDiag] = useState<GoogleAvailabilityResult | null>(null);
  const [proxyProbe, setProxyProbe] = useState<ProxyProbeResult | null>(null);
  const [update, setUpdate] = useState<UpdateRelease | null | undefined>(undefined);
  const [updatePercent, setUpdatePercent] = useState(0);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [downloadedVersion, setDownloadedVersion] = useState<string | null>(null);

  const maximizedRef = useRef(false);
  const latestRunning = useRef<Running | null>(null);
  const autoCheckedRef = useRef(false);
  const routeRef = useRef<HTMLElement>(null);
  const previousDepth = useRef(0);
  const previousPageKey = useRef('main');
  const triggerRef = useRef<HTMLElement | null>(null);
  const { busy, execute } = useOperations();

  function refreshTraceInBackground() {
    void send<NetworkTraceResult>('trace-network')
      .then((networkTrace) => {
        setState((prev) => prev && { ...prev, networkTrace });
      })
      .catch(() => {});
  }

  async function refresh() {
    const data = await send<State>('state');
    if (latestRunning.current && latestRunning.current.version > data.running.version) {
      data.running = latestRunning.current;
    }
    latestRunning.current = data.running;
    setState(data);
    setLoadError('');
    const cachedAt = data.networkTrace?.checkedAt ? Date.parse(data.networkTrace.checkedAt) : 0;
    if (!data.networkTrace || Date.now() - cachedAt > 120_000) {
      refreshTraceInBackground();
    }
    if (!autoCheckedRef.current) {
      autoCheckedRef.current = true;
      if (data.preferences.autoCheckUpdates !== false) {
        void send<UpdateRelease | null>('check-update')
          .then((res) => {
            if (res) {
              setUpdate(res);
              setUpdateDismissed(false);
            }
          })
          .catch(() => {});
      }
    }
    return data;
  }

  async function downloadAndApplyUpdate(mirrorId?: string) {
    await run('download-update', async () => {
      if (!update) return;
      if (downloadedVersion !== update.version) {
        setUpdatePercent(0);
        await send('download-update', mirrorId ? { mirrorId } : undefined);
        setDownloadedVersion(update.version);
      }
      await send('apply-update');
    });
  }

  async function run<T>(name: string, operation: () => Promise<T>): Promise<T | undefined> {
    try {
      return await execute(name, operation);
    } catch (err) {
      const message = (err as Error).message;
      if (state) setToast({ message, error: true });
      else setLoadError(message);
    }
  }

  useEffect(() => {
    const off = subscribe((data) => {
      if (data.type === 'window-state') {
        maximizedRef.current = data.maximized;
        setState((cur) => cur && { ...cur, backdropAvailable: data.backdropAvailable });
      }
      if (data.type === 'running' && (!latestRunning.current || data.running.version >= latestRunning.current.version)) {
        latestRunning.current = data.running;
        setState((prev) => prev && { ...prev, running: data.running });
      }
      if (data.type === 'accounts') {
        setState((prev) => prev && { ...prev, accounts: data.accounts, liveAccount: data.liveAccount });
      }
      if (data.type === 'update-progress') setUpdatePercent(data.percent);
      if (data.type === 'protocol') {
        setSettingsOpen(false);
        setSubRoute(null);
        setTab(PROTOCOL_TABS[data.route] ?? 'overview');
      }
    });
    void run('state', refresh);
    return off;
  }, []);

  useEffect(() => {
    const border = 5;
    const corner = 14;
    const hitAt = (x: number, y: number): { hit: number; cursor: string } | null => {
      if (maximizedRef.current) return null;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const left = x < border;
      const right = x >= w - border;
      const top = y < border;
      const bottom = y >= h - border;
      if (!left && !right && !top && !bottom) return null;
      if (top) {
        if (x < corner) return { hit: 13, cursor: 'nwse-resize' };
        if (x >= w - corner) return { hit: 14, cursor: 'nesw-resize' };
        return { hit: 12, cursor: 'ns-resize' };
      }
      if (bottom) {
        if (x < corner) return { hit: 16, cursor: 'nesw-resize' };
        if (x >= w - corner) return { hit: 17, cursor: 'nwse-resize' };
        return { hit: 15, cursor: 'ns-resize' };
      }
      if (y < corner) return { hit: left ? 13 : 14, cursor: left ? 'nwse-resize' : 'nesw-resize' };
      if (y >= h - corner) return { hit: left ? 16 : 17, cursor: left ? 'nesw-resize' : 'nwse-resize' };
      return { hit: left ? 10 : 11, cursor: 'ew-resize' };
    };
    let lastCursor = '';
    const onMove = (e: PointerEvent) => {
      const nextCursor = hitAt(e.clientX, e.clientY)?.cursor ?? '';
      if (nextCursor !== lastCursor) {
        lastCursor = nextCursor;
        document.documentElement.style.cursor = nextCursor;
      }
    };
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const match = hitAt(e.clientX, e.clientY);
      if (!match) return;
      e.preventDefault();
      e.stopPropagation();
      windowAction('window-resize', { hit: match.hit });
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onDown, { capture: true });
    return () => {
      document.documentElement.style.cursor = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onDown, { capture: true });
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4600);
    return () => clearTimeout(timer);
  }, [toast]);

  function openSubRoute(next: Exclude<SubRoute, null>) {
    if (busy) return;
    triggerRef.current = document.activeElement as HTMLElement;
    setSubRoute(next);
  }

  function goBack() {
    if (busy) return;
    if (settingsOpen) setSettingsOpen(false);
    else if (subRoute) setSubRoute(null);
  }

  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (e: KeyboardEvent) => {
    if (e.isComposing || e.defaultPrevented) return;
    if ((settingsOpen || subRoute) && (e.key === 'Escape' || (e.altKey && e.key === 'ArrowLeft'))) {
      e.preventDefault();
      goBack();
      return;
    }
    if (e.key === 'F5' && !subRoute) {
      e.preventDefault();
      void run('refresh', refresh);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const activePageKey = settingsOpen ? 'settings' : subRoute ? `sub:${subRoute.kind}` : 'main';
  const activeDepth = settingsOpen || subRoute ? 1 : 0;

  useLayoutEffect(() => {
    if (previousPageKey.current === activePageKey) return;
    const fromKey = previousPageKey.current;
    const fromDepth = previousDepth.current;
    previousPageKey.current = activePageKey;
    previousDepth.current = activeDepth;

    const page = routeRef.current?.querySelector<HTMLElement>('[data-page]');
    if (page && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const forward = activeDepth >= fromDepth;
      page.animate(
        [
          { opacity: 0.25, transform: `translateX(${forward ? 10 : -8}px)` },
          { opacity: 1, transform: 'none' }
        ],
        { duration: 180, easing: 'cubic-bezier(.22, 1, .36, 1)' }
      );
    }

    const focusTarget =
      (fromKey === 'settings' ? document.getElementById('app-settings') : null) ??
      (activeDepth === 0 && triggerRef.current?.isConnected ? triggerRef.current : null) ??
      page?.querySelector<HTMLElement>('[data-back]');
    focusTarget?.focus({ preventScroll: true });
  }, [activePageKey, activeDepth]);

  async function saveProxyConfig(next: SnowHaloProxyConfig) {
    await run('save-proxy-config', async () => {
      const res = await send<{ config: SnowHaloProxyConfig; sandbox: SandboxStatus }>('save-proxy-config', { payload: next });
      setState((prev) => prev && { ...prev, proxyConfig: res.config, sandbox: res.sandbox });
      setToast({ message: '已保存' });
      refreshTraceInBackground();
    });
  }

  async function saveCodeSandbox(next: CodeSandboxSettings) {
    await run('save-code-sandbox', async () => {
      const res = await send<{ config: SnowHaloProxyConfig; sandbox: SandboxStatus }>('save-code-sandbox', { payload: next });
      setState((prev) => prev && { ...prev, proxyConfig: res.config, sandbox: res.sandbox });
      setToast({ message: '已保存沙盒配置' });
    });
  }

  async function changeAppearance(appearance: Appearance) {
    try {
      await execute('appearance', async () => {
        const preferences = await send<Preferences>('set-appearance', appearance);
        setState((current) => current && { ...current, preferences });
      });
    } catch (err) {
      windowAction('window-end-preview');
      setToast({ message: (err as Error).message, error: true });
    }
  }

  function changeAutoStart(enabled: boolean, prompted = false) {
    return run('auto-start', async () => {
      const next = await send<Pick<State, 'autoStartEnabled' | 'preferences'>>('set-auto-start', { enabled, prompted });
      setState((prev) => prev && { ...prev, ...next });
    });
  }

  function createOrRepairShortcut(prompted = false) {
    return run('shortcut', async () => {
      const res = await send<{ shortcut: ShortcutStatus; preferences: Preferences }>('create-shortcut', { prompted });
      setState((prev) => prev && { ...prev, shortcut: res.shortcut, preferences: res.preferences });
      setToast({ message: '桌面快捷方式已就绪。' });
    });
  }

  const probeProxy = async () => {
    if (!state) return;
    await run('probe-proxy', async () => {
      const res = await send<ProxyProbeResult>('probe-proxy', { proxy: state.proxyConfig.proxy });
      setProxyProbe(res);
      setToast({ message: res.message, error: !res.ok });
    });
  };

  const probeGoogle = async () => {
    await run('probe-google', async () => {
      const res = await send<GoogleAvailabilityResult>('probe-google');
      setDiag(res);
      setToast({ message: res.antigravity.detail });
    });
  };

  const runClientAction = (name: string, action: 'launch-antigravity' | 'restart-antigravity' | 'stop-antigravity') => {
    void run(name, async () => {
      const msg = await send<string>(action);
      setToast({ message: msg });
    });
  };

  const notice = loadError || state?.client.error || state?.running.error;

  return (
    <>
      {state?.preferences.customBackground && (
        <div
          className="custom-background"
          aria-hidden="true"
          style={{ '--saved-transparency': state.preferences.backgroundTransparency } as CSSProperties}
        >
          <img
            className="custom-background-image"
            src={`/backgrounds/${encodeURIComponent(state.preferences.customBackground)}`}
            alt=""
          />
        </div>
      )}

      <TitleBar
        settingsOpen={settingsOpen}
        disabled={!state || (!!busy && busy !== 'oauth-login')}
        settings={() => {
          if (!settingsOpen) triggerRef.current = document.activeElement as HTMLElement;
          setSettingsOpen((open) => !open);
        }}
      />

      {!settingsOpen && !subRoute && notice && (
        <div className="notice" role="alert">
          <span>{notice}</span>
          <ActionButton size="small" onClick={() => void run('refresh', refresh)}>重新检查</ActionButton>
        </div>
      )}

      {!settingsOpen && !subRoute && update && !updateDismissed && (
        <div className="notice is-info" role="status">
          <span>
            发现新版本 v{update.version}（{(update.size / 1024 / 1024).toFixed(1)} MB）
          </span>
          <div className="notice-actions">
            <ActionButton
              size="small"
              variant="primary"
              disabled={!!busy || !update.signatureVerified || !update.mirrors?.some((m) => m.verified)}
              onClick={() => void downloadAndApplyUpdate(update.recommendedMirrorId ?? undefined)}
            >
              {busy === 'download-update'
                ? `正在下载 ${updatePercent}%`
                : state?.app.installed ? '关闭并安装' : '下载并重启'}
            </ActionButton>
            <ActionButton
              size="small"
              disabled={!!busy}
              onClick={() => {
                triggerRef.current = document.activeElement as HTMLElement;
                setSettingsOpen(true);
              }}
            >
              详情
            </ActionButton>
            <ActionButton size="small" disabled={!!busy} onClick={() => setUpdateDismissed(true)}>
              稍后
            </ActionButton>
          </div>
        </div>
      )}

      <main className="page-route" ref={routeRef}>
        {!state && !loadError && (
          <section className="loading" role="status">
            <span className="spinner" />
            正在读取…
          </section>
        )}

        {state && !settingsOpen && !subRoute && (
          <div className="nav-shell" data-page>
            <nav className="nav-tabs" role="tablist">
              <div className="nav-tabs-inner">
                {(
                  [
                    ['overview', '概况'],
                    ['app', '应用'],
                    ['accounts', '账号'],
                    ['processes', '进程'],
                    ['network', '网络'],
                    ['sandbox', '沙箱'],
                    ['extensions', '扩展']
                  ] as const
                ).map(([id, title]) => (
                  <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
                    {title}
                  </button>
                ))}
              </div>
            </nav>

            <div className="tab-scroll">
              {tab === 'overview' && (
                <section key="overview" role="tabpanel" className="tab-panel">
                  <OverviewPage
                    state={state}
                    busy={busy}
                    diag={diag}
                    onLaunch={() => runClientAction('launch', 'launch-antigravity')}
                    onRestart={() => runClientAction('restart', 'restart-antigravity')}
                    onStop={() => runClientAction('stop', 'stop-antigravity')}
                    onNavigateTab={setTab}
                  />
                </section>
              )}

              {tab === 'app' && (
                <section key="app" role="tabpanel" className="tab-panel">
                  <AppTab
                    state={state}
                    busy={busy}
                    onLaunch={() => runClientAction('launch', 'launch-antigravity')}
                    onRestart={() => runClientAction('restart', 'restart-antigravity')}
                    onStop={() => runClientAction('stop', 'stop-antigravity')}
                    onChangeClient={(action) =>
                      void run('client-path', async () => {
                        if (await send<boolean>(action)) await refresh();
                      })
                    }
                    onCreateShortcut={() => void createOrRepairShortcut(false)}
                    onLocateShortcut={() => void run('locate-shortcut', () => send('locate-shortcut'))}
                    onRemoveShortcut={() =>
                      void run('shortcut', async () => {
                        const shortcut = await send<ShortcutStatus>('remove-shortcut');
                        setState((prev) => prev && { ...prev, shortcut });
                        setToast({ message: '已删除桌面快捷方式。' });
                      })
                    }
                  />
                </section>
              )}

              {tab === 'accounts' && (
                <section key="accounts" role="tabpanel" className="tab-panel">
                  <AccountsPage
                    state={state}
                    busy={busy}
                    onOAuthLogin={async () => {
                      await run('oauth-login', async () => {
                        const res = await send<{ account: AccountSummary; accounts: State['accounts']; live: State['liveAccount'] }>('oauth-login');
                        setState((p) => p && { ...p, accounts: res.accounts, liveAccount: res.live });
                        setToast({ message: `OAuth 登录成功：${res.account.email}` });
                      });
                    }}
                    onCancelOAuth={() => void send('cancel-oauth-login')}
                    onOpenImport={() => openSubRoute({ kind: 'account-import' })}
                    onOpenExport={(acc) => {
                      void run('export-account', async () => {
                        const res = await send<{ json: string }>('export-account', { id: acc.id });
                        openSubRoute({ kind: 'account-export', email: acc.email, json: res.json });
                      });
                    }}
                    onOpenRename={(acc) => openSubRoute({ kind: 'account-rename', account: acc })}
                    onDelete={async (id) => {
                      await run('delete-account', async () => {
                        const res = await send<{ accounts: State['accounts'] }>('delete-account', { id });
                        setState((p) => p && { ...p, accounts: res.accounts });
                        setToast({ message: '已移除该账号记录。' });
                      });
                    }}
                    onSwitch={async (id) => {
                      await run('switch-account', async () => {
                        const res = await send<{ email: string; accounts: State['accounts']; live: State['liveAccount'] }>('switch-account', {
                          id,
                          restart: state.preferences.restartOnSwitch
                        });
                        setState((p) => p && { ...p, accounts: res.accounts, liveAccount: res.live });
                        setToast({ message: `已切换至 ${res.email}` });
                      });
                    }}
                    onProbeQuota={async (id) => {
                      await run(`quota-${id}`, async () => {
                        const res = await send<{ accounts: State['accounts'] }>('probe-account-quota', { id });
                        setState((p) => p && { ...p, accounts: res.accounts });
                        setToast({ message: '已更新配额状态。' });
                      });
                    }}
                  />
                </section>
              )}

              {tab === 'processes' && (
                <section key="processes" role="tabpanel" className="tab-panel">
                  <ProcessesPage
                    running={state.running}
                    busy={busy}
                    onRefresh={() => void run('refresh', refresh)}
                  />
                </section>
              )}

              {tab === 'network' && (
                <section key="network" role="tabpanel" className="tab-panel">
                  <NetworkPage
                    state={state}
                    busy={busy}
                    diag={diag}
                    proxyProbe={proxyProbe}
                    onSaveConfig={saveProxyConfig}
                    onOpenSub={(kind) => openSubRoute({ kind })}
                    onProbeProxy={probeProxy}
                    onProbeGoogle={probeGoogle}
                  />
                </section>
              )}

              {tab === 'sandbox' && (
                <section key="sandbox" role="tabpanel" className="tab-panel">
                  <SandboxTab
                    sandbox={state.sandbox}
                    proxyConfig={state.proxyConfig}
                    busy={busy}
                    onSaveCodeSandbox={saveCodeSandbox}
                    onSaveProxyConfig={saveProxyConfig}
                  />
                </section>
              )}

              {tab === 'extensions' && (
                <section key="extensions" role="tabpanel" className="tab-panel">
                  <ExtensionsPage
                    proxyConfig={state.proxyConfig}
                    busy={busy}
                    onSaveProxyConfig={saveProxyConfig}
                  />
                </section>
              )}
            </div>
          </div>
        )}

        {state && !settingsOpen && (subRoute?.kind === 'proxy-server' || subRoute?.kind === 'proxy-routing') && (
          <ProxyConfigSubPage
            kind={subRoute.kind}
            config={state.proxyConfig}
            busy={busy}
            onBack={goBack}
            onSave={saveProxyConfig}
            onDetectSystemProxy={() =>
              run('detect-system-proxy', () => send<{ type: 'socks5' | 'http'; host: string; port: number }>('detect-system-proxy'))
            }
          />
        )}

        {state && !settingsOpen && subRoute?.kind === 'account-import' && (
          <ImportAccountSubPage
            busy={busy}
            onBack={goBack}
            onSubmit={async (json, label) => {
              await run('import-account', async () => {
                const res = await send<{ accounts: State['accounts']; live: State['liveAccount'] }>('import-account', { json, label });
                setState((p) => p && { ...p, accounts: res.accounts, liveAccount: res.live });
                setToast({ message: '已导入账号凭据。' });
              });
            }}
          />
        )}

        {state && !settingsOpen && subRoute?.kind === 'account-export' && (
          <ExportAccountSubPage
            email={subRoute.email}
            json={subRoute.json}
            onBack={goBack}
          />
        )}

        {state && !settingsOpen && subRoute?.kind === 'account-rename' && (
          <RenameAccountSubPage
            email={subRoute.account.email}
            initialLabel={subRoute.account.label}
            busy={busy}
            onBack={goBack}
            onSubmit={async (label) => {
              await run('rename-account', async () => {
                const res = await send<{ accounts: State['accounts'] }>('rename-account', { id: subRoute.account.id, label });
                setState((p) => p && { ...p, accounts: res.accounts });
                setToast({ message: '已更新备注。' });
              });
            }}
          />
        )}

        {state && settingsOpen && (
          <div className="preferences-scroll" data-page>
            <PreferencesPage
              app={state.app}
              preferences={state.preferences}
              autoStartEnabled={state.autoStartEnabled}
              client={state.client}
              available={state.backdropAvailable}
              update={update}
              updatePercent={updatePercent}
              downloaded={!!update && downloadedVersion === update.version}
              busy={busy}
              back={goBack}
              changeClient={(action) =>
                void run('client-path', async () => {
                  if (await send<boolean>(action)) await refresh();
                })
              }
              changeAutoStart={(enabled) => void changeAutoStart(enabled)}
              changeRestartOnSwitch={(enabled) =>
                void run('restart-on-switch', async () => {
                  const preferences = await send<Preferences>('set-restart-on-switch', { enabled });
                  setState((prev) => prev && { ...prev, preferences });
                })
              }
              changeAutoCheckUpdates={(enabled) =>
                void run('auto-check-updates', async () => {
                  const preferences = await send<Preferences>('set-auto-check-updates', { enabled });
                  setState((prev) => prev && { ...prev, preferences });
                })
              }
              changeAppearance={changeAppearance}
              changeBackground={(action) =>
                void run('background', async () => {
                  const prefs = await send<Preferences | null>(action);
                  if (prefs) setState((c) => c && { ...c, preferences: prefs });
                })
              }
              checkUpdate={() =>
                void run('check-update', async () => {
                  const res = await send<UpdateRelease | null>('check-update');
                  setUpdate(res);
                  if (res) {
                    setUpdateDismissed(false);
                    setToast({ message: `发现新版本 ${res.version}` });
                  } else {
                    setToast({ message: `当前已是最新版本 (v${state.app.version})` });
                  }
                })
              }
              probeUpdateMirrors={() =>
                void run('probe-update-mirrors', async () => {
                  const res = await send<UpdateRelease>('probe-update-mirrors');
                  setUpdate(res);
                  const hasVerified = !!res.mirrors?.some((m) => m.verified);
                  setToast({
                    message: hasVerified ? '测速完成' : '暂无可用镜像',
                    error: !hasVerified
                  });
                })
              }
              downloadUpdate={(mirrorId) => void downloadAndApplyUpdate(mirrorId)}
              openDataDir={() => void send('open-data-dir')}
            />
          </div>
        )}

        {state && !state.preferences.autoStartPrompted && (
          <div className="modal-backdrop" role="presentation">
            <div className="modal-dialog" role="dialog" aria-modal="true">
              <h2>开机自启动</h2>
              <p>是否在登录 Windows 时自动启动 SnowHalo？</p>
              <div className="modal-actions">
                <ActionButton disabled={!!busy} onClick={() => void changeAutoStart(false, true)}>暂不</ActionButton>
                <ActionButton variant="primary" disabled={!!busy} onClick={() => void changeAutoStart(true, true)}>开启</ActionButton>
              </div>
            </div>
          </div>
        )}

        {state && state.preferences.autoStartPrompted && !state.preferences.shortcutPrompted && (
          <div className="modal-backdrop" role="presentation">
            <div className="modal-dialog" role="dialog" aria-modal="true">
              <h2>创建桌面快捷方式</h2>
              <p>是否在桌面创建带精确代理与无限制沙盒的 Antigravity 快捷方式？</p>
              <div className="modal-actions">
                <ActionButton
                  disabled={!!busy}
                  onClick={() =>
                    void run('shortcut', async () => {
                      const preferences = await send<Preferences>('dismiss-shortcut-prompt');
                      setState((prev) => prev && { ...prev, preferences });
                    })
                  }
                >
                  暂不
                </ActionButton>
                <ActionButton variant="primary" disabled={!!busy} onClick={() => void createOrRepairShortcut(true)}>
                  创建
                </ActionButton>
              </div>
            </div>
          </div>
        )}
      </main>

      <div className={'toast' + (toast?.error ? ' is-error' : '')} role="status" hidden={!toast}>
        {toast?.message}
      </div>
    </>
  );
}
