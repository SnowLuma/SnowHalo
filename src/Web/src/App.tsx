import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { send, subscribe, windowAction } from './bridge';
import { AccountsPage } from './components/AccountsPage';
import { LogsPage } from './components/LogsPage';
import { OverviewPage } from './components/OverviewPage';
import { PreferencesPage } from './components/PreferencesPage';
import { ProxyPage } from './components/ProxyPage';
import { TitleBar } from './components/TitleBar';
import { ExportAccountSubPage, ImportAccountSubPage, RenameAccountSubPage } from './components/accounts/AccountSubPages';
import { ActionButton } from './components/common/ActionButton';
import { ProxyConfigSubPage, type ProxySubKind } from './components/proxy/ProxySubPages';
import { SandboxConfigPage } from './components/sandbox/SandboxConfigPage';
import type {
  AccountSummary,
  Appearance,
  CodeSandboxSettings,
  GoogleAvailabilityResult,
  Preferences,
  ProxyProbeResult,
  Running,
  SandboxStatus,
  SnowHaloProxyConfig,
  State
} from './model';
import { useOperations } from './operations';

type Tab = 'overview' | 'accounts' | 'proxy' | 'logs';
const PROTOCOL_TABS: Record<string, Tab> = {
  accounts: 'accounts',
  proxy: 'proxy',
  logs: 'logs'
};
type SubRoute =
  | null
  | { kind: 'sandbox' }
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
  const [logs, setLogs] = useState<string[]>([]);

  const maximizedRef = useRef(false);
  const latestRunning = useRef<Running | null>(null);
  const routeRef = useRef<HTMLElement>(null);
  const previousDepth = useRef(0);
  const previousPageKey = useRef('main');
  const triggerRef = useRef<HTMLElement | null>(null);
  const { busy, execute } = useOperations();

  async function refresh() {
    const data = await send<State>('state');
    if (latestRunning.current && latestRunning.current.version > data.running.version) {
      data.running = latestRunning.current;
    }
    latestRunning.current = data.running;
    setState(data);
    setLoadError('');
    return data;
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
    const onMove = (e: PointerEvent) => {
      document.documentElement.style.cursor = hitAt(e.clientX, e.clientY)?.cursor ?? '';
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

  const refreshLogs = async () => {
    const res = await send<string[]>('read-logs');
    setLogs(res);
  };

  const clearLogs = async () => {
    await run('clear-logs', async () => {
      setLogs(await send<string[]>('clear-logs'));
      setToast({ message: '已清空代理日志。' });
    });
  };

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
      setToast({ message: `连通性诊断完成：${res.antigravity.detail}` });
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
        disabled={!state || !!busy}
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
                    ['overview', '概览'],
                    ['accounts', '账号'],
                    ['proxy', '代理'],
                    ['logs', '日志']
                  ] as const
                ).map(([id, title]) => (
                  <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
                    {title}
                  </button>
                ))}
              </div>
            </nav>

            <div className={`tab-scroll ${tab === 'logs' ? 'is-logs' : ''}`}>
              {tab === 'overview' && (
                <section key="overview" role="tabpanel" className="tab-panel">
                  <OverviewPage
                    state={state}
                    busy={busy}
                    diag={diag}
                    onLaunch={() =>
                      void run('launch', async () => {
                        const msg = await send<string>('launch-antigravity');
                        setToast({ message: msg });
                      })
                    }
                    onRestart={() =>
                      void run('restart', async () => {
                        const msg = await send<string>('restart-antigravity');
                        setToast({ message: msg });
                      })
                    }
                    onStop={() =>
                      void run('stop', async () => {
                        const msg = await send<string>('stop-antigravity');
                        setToast({ message: msg });
                      })
                    }
                    onProbeGoogle={() => void probeGoogle()}
                    onNavigateTab={setTab}
                    onOpenSandbox={() => openSubRoute({ kind: 'sandbox' })}
                    onSaveProxyConfig={saveProxyConfig}
                    onSaveCodeSandbox={saveCodeSandbox}
                  />
                </section>
              )}

              {tab === 'accounts' && (
                <section key="accounts" role="tabpanel" className="tab-panel">
                  <AccountsPage
                    state={state}
                    busy={busy}
                    onCapture={async (label) => {
                      await run('capture-account', async () => {
                        const res = await send<{ accounts: State['accounts']; live: State['liveAccount'] }>('capture-account', { label });
                        setState((p) => p && { ...p, accounts: res.accounts, liveAccount: res.live });
                        setToast({ message: '已捕获并保存当前登录账号。' });
                      });
                    }}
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
                    onSwitch={async (id, restart) => {
                      await run('switch-account', async () => {
                        const res = await send<{ email: string; accounts: State['accounts']; live: State['liveAccount'] }>('switch-account', { id, restart });
                        setState((p) => p && { ...p, accounts: res.accounts, liveAccount: res.live });
                        setToast({ message: `已切换至账号 ${res.email}` });
                      });
                    }}
                    onProbeQuota={async (id) => {
                      await run(`quota-${id}`, async () => {
                        const res = await send<{ accounts: State['accounts'] }>('probe-account-quota', { id });
                        setState((p) => p && { ...p, accounts: res.accounts });
                        setToast({ message: '已更新账号订阅与模型配额状态。' });
                      });
                    }}
                  />
                </section>
              )}

              {tab === 'proxy' && (
                <section key="proxy" role="tabpanel" className="tab-panel">
                  <ProxyPage
                    state={state}
                    busy={busy}
                    diag={diag}
                    proxyProbe={proxyProbe}
                    onSaveConfig={saveProxyConfig}
                    onOpenSub={(kind) => openSubRoute({ kind })}
                    onOpenLogs={() => setTab('logs')}
                    onProbeProxy={probeProxy}
                    onProbeGoogle={probeGoogle}
                  />
                </section>
              )}

              {tab === 'logs' && (
                <section key="logs" role="tabpanel" className="tab-panel is-full">
                  <LogsPage
                    logs={logs}
                    busy={busy}
                    onRefresh={refreshLogs}
                    onClear={clearLogs}
                  />
                </section>
              )}
            </div>
          </div>
        )}

        {state && !settingsOpen && subRoute?.kind === 'sandbox' && (
          <SandboxConfigPage
            sandbox={state.sandbox}
            proxyConfig={state.proxyConfig}
            busy={busy}
            onBack={goBack}
            onSaveCodeSandbox={saveCodeSandbox}
            onSaveProxyConfig={saveProxyConfig}
          />
        )}

        {state && !settingsOpen && (subRoute?.kind === 'proxy-server' || subRoute?.kind === 'proxy-routing' || subRoute?.kind === 'proxy-injection') && (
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
              busy={busy}
              back={goBack}
              changeClient={(action) =>
                void run('client-path', async () => {
                  if (await send<boolean>(action)) await refresh();
                })
              }
              changeAutoStart={(enabled) => void changeAutoStart(enabled)}
              changeAppearance={changeAppearance}
              changeBackground={(action) =>
                void run('background', async () => {
                  const prefs = await send<Preferences | null>(action);
                  if (prefs) setState((c) => c && { ...c, preferences: prefs });
                })
              }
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
      </main>

      <div className={'toast' + (toast?.error ? ' is-error' : '')} role="status" hidden={!toast}>
        {toast?.message}
      </div>
    </>
  );
}
