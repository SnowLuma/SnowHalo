import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { send, subscribe, windowAction } from './bridge';
import { AccountsPage } from './components/AccountsPage';
import { OverviewPage } from './components/OverviewPage';
import { PreferencesPage } from './components/PreferencesPage';
import { ProxyPage } from './components/ProxyPage';
import { SandboxOverlayPage } from './components/SandboxOverlayPage';
import { TitleBar } from './components/TitleBar';
import { ActionButton } from './components/common/ActionButton';
import type {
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

type Tab = 'overview' | 'accounts' | 'proxy' | 'sandbox';

export function App() {
  const [state, setState] = useState<State | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [toast, setToast] = useState<{ message: string; error?: boolean } | null>(null);
  const [diag, setDiag] = useState<GoogleAvailabilityResult | null>(null);
  const [proxyProbe, setProxyProbe] = useState<ProxyProbeResult | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const maximizedRef = useRef(false);
  const latestRunning = useRef<Running | null>(null);
  const { busy, execute } = useOperations();

  const report = (message: string) => setToast({ message, error: true });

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
        if (data.route === 'accounts') setTab('accounts');
        else if (data.route === 'proxy') setTab('proxy');
        else if (data.route === 'sandbox') setTab('sandbox');
        else setTab('overview');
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

  async function applyUnrestrictedPreset(enabled: boolean) {
    await run('apply-unrestricted-sandbox', async () => {
      const res = await send<{ config: SnowHaloProxyConfig; sandbox: SandboxStatus }>('apply-unrestricted-sandbox', { enabled });
      setState((prev) => prev && { ...prev, proxyConfig: res.config, sandbox: res.sandbox });
      setToast({ message: enabled ? '已开启无限制代码沙盒' : '已恢复默认沙盒' });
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
      report((err as Error).message);
    }
  }

  function changeAutoStart(enabled: boolean, prompted = false) {
    return run('auto-start', async () => {
      const next = await send<Pick<State, 'autoStartEnabled' | 'preferences'>>('set-auto-start', { enabled, prompted });
      setState((prev) => prev && { ...prev, ...next });
    });
  }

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
        settings={() => setSettingsOpen((open) => !open)}
      />

      {!settingsOpen && notice && (
        <div className="notice" role="alert">
          <span>{notice}</span>
          <ActionButton size="small" onClick={() => void run('refresh', refresh)}>重新检查</ActionButton>
        </div>
      )}

      <main className="page-route">
        {!state && !loadError && (
          <section className="loading" role="status">
            <span className="spinner" />
            正在读取…
          </section>
        )}

        {state && !settingsOpen && (
          <div className="nav-shell">
            <nav className="nav-tabs" role="tablist">
              {(
                [
                  ['overview', '概览'],
                  ['accounts', '账号'],
                  ['proxy', '代理'],
                  ['sandbox', '沙盒与浮窗']
                ] as const
              ).map(([id, title]) => (
                <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
                  {title}
                </button>
              ))}
            </nav>

            <div className="tab-scroll">
              {tab === 'overview' && (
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
                  onProbeGoogle={() =>
                    void run('probe-google', async () => {
                      const res = await send<GoogleAvailabilityResult>('probe-google');
                      setDiag(res);
                      setToast({ message: `连通性诊断完成：${res.antigravity.detail}` });
                    })
                  }
                  onNavigateTab={setTab}
                  onToggleProxy={(enabled) =>
                    void saveProxyConfig({ ...state.proxyConfig, proxy: { ...state.proxyConfig.proxy, enabled } })
                  }
                  onToggleUnrestrictedSandbox={(enabled) => void applyUnrestrictedPreset(enabled)}
                  onToggleOverlay={(enabled) =>
                    void saveProxyConfig({ ...state.proxyConfig, overlay: { ...state.proxyConfig.overlay, enabled } })
                  }
                />
              )}

              {tab === 'accounts' && (
                <AccountsPage
                  state={state}
                  busy={busy}
                  onCapture={async (label) => {
                    await run('capture-account', async () => {
                      const res = await send<{ accounts: State['accounts']; live: State['liveAccount'] }>('capture-account', { label });
                      setState((p) => p && { ...p, accounts: res.accounts, liveAccount: res.live });
                      setToast({ message: '已捕获并加密保存当前登录账号。' });
                    });
                  }}
                  onImport={async (json, label) => {
                    await run('import-account', async () => {
                      const res = await send<{ accounts: State['accounts']; live: State['liveAccount'] }>('import-account', { json, label });
                      setState((p) => p && { ...p, accounts: res.accounts, liveAccount: res.live });
                      setToast({ message: '已导入账号凭据。' });
                    });
                  }}
                  onExport={(id) => run('export-account', async () => (await send<{ json: string }>('export-account', { id })).json)}
                  onRename={async (id, label) => {
                    await run('rename-account', async () => {
                      const res = await send<{ accounts: State['accounts'] }>('rename-account', { id, label });
                      setState((p) => p && { ...p, accounts: res.accounts });
                    });
                  }}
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
              )}

              {tab === 'proxy' && (
                <ProxyPage
                  state={state}
                  busy={busy}
                  diag={diag}
                  proxyProbe={proxyProbe}
                  logs={logs}
                  onSaveConfig={saveProxyConfig}
                  onImportLegacy={async () => {
                    await run('import-legacy-proxy', async () => {
                      const res = await send<{ config: SnowHaloProxyConfig; sandbox: SandboxStatus }>('import-legacy-proxy');
                      setState((p) => p && { ...p, proxyConfig: res.config, sandbox: res.sandbox });
                      setToast({ message: '已从旧版 antigravity-proxy config.json 导入配置。' });
                    });
                  }}
                  onDetectSystemProxy={() =>
                    run('detect-system-proxy', () => send<{ type: 'socks5' | 'http'; host: string; port: number }>('detect-system-proxy'))
                  }
                  onProbeProxy={async (proxy) => {
                    await run('probe-proxy', async () => {
                      const res = await send<ProxyProbeResult>('probe-proxy', { proxy });
                      setProxyProbe(res);
                      setToast({ message: res.message, error: !res.ok });
                    });
                  }}
                  onProbeGoogle={async () => {
                    await run('probe-google', async () => {
                      const res = await send<GoogleAvailabilityResult>('probe-google');
                      setDiag(res);
                    });
                  }}
                  onRefreshLogs={async () => {
                    const res = await send<string[]>('read-logs');
                    setLogs(res);
                  }}
                  onClearLogs={async () => {
                    await run('clear-logs', async () => {
                      setLogs(await send<string[]>('clear-logs'));
                      setToast({ message: '已清空代理日志。' });
                    });
                  }}
                />
              )}

              {tab === 'sandbox' && (
                <SandboxOverlayPage
                  state={state}
                  busy={busy}
                  onSaveProxyConfig={saveProxyConfig}
                  onSaveCodeSandbox={saveCodeSandbox}
                  onApplyUnrestrictedPreset={applyUnrestrictedPreset}
                  onCreateShortcut={async () => {
                    await run('create-desktop-shortcut', async () => {
                      const sb = await send<SandboxStatus>('create-desktop-shortcut');
                      setState((p) => p && { ...p, sandbox: sb });
                      setToast({ message: '已创建桌面快捷方式：Antigravity (SnowHalo)' });
                    });
                  }}
                  onRemoveShortcut={async () => {
                    await run('remove-desktop-shortcut', async () => {
                      const sb = await send<SandboxStatus>('remove-desktop-shortcut');
                      setState((p) => p && { ...p, sandbox: sb });
                      setToast({ message: '已移除桌面快捷方式。' });
                    });
                  }}
                  onCreateAgyHelper={async () => {
                    await run('create-agy-helper', async () => {
                      const sb = await send<SandboxStatus>('create-agy-helper');
                      setState((p) => p && { ...p, sandbox: sb });
                      setToast({ message: '已生成 agy-unrestricted.cmd 无限制脚本。' });
                    });
                  }}
                />
              )}
            </div>
          </div>
        )}

        {state && settingsOpen && (
          <div className="preferences-scroll">
            <PreferencesPage
              app={state.app}
              preferences={state.preferences}
              autoStartEnabled={state.autoStartEnabled}
              client={state.client}
              available={state.backdropAvailable}
              busy={busy}
              back={() => setSettingsOpen(false)}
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
                <ActionButton variant="solid" disabled={!!busy} onClick={() => void changeAutoStart(true, true)}>开启</ActionButton>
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
