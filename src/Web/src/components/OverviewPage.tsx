import type { GoogleAvailabilityResult, State } from '../model';

interface Props {
  state: State;
  busy: string | null;
  diag: GoogleAvailabilityResult | null;
  onLaunch(): void;
  onRestart(): void;
  onStop(): void;
  onProbeGoogle(): void;
  onNavigateTab(tab: 'accounts' | 'proxy' | 'sandbox'): void;
  onToggleProxy(enabled: boolean): void;
  onToggleSandbox(enabled: boolean): void;
  onToggleOverlay(enabled: boolean): void;
}

export function OverviewPage({
  state,
  busy,
  diag,
  onLaunch,
  onRestart,
  onStop,
  onProbeGoogle,
  onNavigateTab,
  onToggleProxy,
  onToggleSandbox,
  onToggleOverlay
}: Props) {
  const { running, proxyConfig, liveAccount, accounts, sandbox } = state;
  const activeAccount = accounts.find((a) => a.isCurrent);
  const proxySummary = proxyConfig.proxy.enabled
    ? `${proxyConfig.proxy.type.toUpperCase()} ${proxyConfig.proxy.host}:${proxyConfig.proxy.port}`
    : '直连模式';

  return (
    <div className="page-wrap">
      <section className="hero-banner">
        <div className="hero-title">
          <h1>Antigravity 控制台</h1>
          <div className="hero-meta">
            <span className={`status-pill ${running.running ? (running.shellInjected ? 'is-live' : 'is-warn') : ''}`}>
              <span className="status-dot" />
              {running.running
                ? running.shellInjected
                  ? `运行中 · 已注入 SnowHalo (PID ${running.mainPid ?? '-'})`
                  : '运行中 · 未经 SnowHalo 启动器注入'
                : 'Antigravity 未运行'}
            </span>
            <span>单实例原生运行（无分身隔离）</span>
          </div>
        </div>

        <div className="hero-actions">
          {!running.running ? (
            <button className="button primary" disabled={!!busy} onClick={onLaunch}>
              {busy === 'launch' && <span className="spinner" />}
              启动 Antigravity
            </button>
          ) : (
            <>
              <button className="button primary" disabled={!!busy} onClick={onLaunch}>
                激活窗口
              </button>
              <button className="button outline" disabled={!!busy} onClick={onRestart}>
                {busy === 'restart' && <span className="spinner" />}
                重启并注入
              </button>
              <button className="button danger" disabled={!!busy} onClick={onStop}>
                关闭进程
              </button>
            </>
          )}
        </div>
      </section>

      <div className="card-grid">
        <section className="glass-card">
          <div className="card-head">
            <h3>透明代理引擎</h3>
            <input
              className="switch"
              type="checkbox"
              role="switch"
              disabled={!!busy}
              checked={proxyConfig.proxy.enabled}
              onChange={(e) => onToggleProxy(e.currentTarget.checked)}
            />
          </div>
          <dl className="kv-list">
            <div className="kv-row">
              <dt>通道地址</dt>
              <dd className="mono">{proxySummary}</dd>
            </div>
            <div className="kv-row">
              <dt>Fake-IP / DNS</dt>
              <dd className="mono">
                {proxyConfig.fake_ip.enabled ? proxyConfig.fake_ip.cidr : '关闭'} · {proxyConfig.proxy_rules.dns_mode}
              </dd>
            </div>
            <div className="kv-row">
              <dt>子进程注入</dt>
              <dd>{proxyConfig.child_injection ? `${proxyConfig.child_injection_mode} 模式` : '关闭'}</dd>
            </div>
            {diag?.egress && (
              <div className="kv-row">
                <dt>出口 IP</dt>
                <dd className="mono">
                  {diag.egress.ok
                    ? `${diag.egress.ip} (${diag.egress.country} · ${diag.egress.isDatacenter ? '机房' : '原生/ISP'})`
                    : '探测失败'}
                </dd>
              </div>
            )}
          </dl>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="button outline small" disabled={!!busy} onClick={onProbeGoogle}>
              {busy === 'probe-google' ? '检测中…' : '一键连通性诊断'}
            </button>
            <button className="button small" onClick={() => onNavigateTab('proxy')}>代理详情 →</button>
          </div>
        </section>

        <section className="glass-card">
          <div className="card-head">
            <h3>当前 Google 账号</h3>
            <span className={`status-pill ${liveAccount.signedIn ? 'is-live' : 'is-warn'}`}>
              {liveAccount.signedIn ? '已登录' : '未登录'}
            </span>
          </div>
          <dl className="kv-list">
            <div className="kv-row">
              <dt>当前邮箱</dt>
              <dd className="mono">{liveAccount.email ?? '未检测到登录账号'}</dd>
            </div>
            <div className="kv-row">
              <dt>账号库数量</dt>
              <dd>{accounts.length} 个已保存账号</dd>
            </div>
            <div className="kv-row">
              <dt>订阅等级</dt>
              <dd>{activeAccount?.quota?.tier ?? '未查询'}</dd>
            </div>
          </dl>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="button outline small" onClick={() => onNavigateTab('accounts')}>
              切换与配额管理 →
            </button>
          </div>
        </section>

        <section className="glass-card">
          <div className="card-head">
            <h3>无限制沙盒 & 界面内 UI</h3>
            <span className={`status-pill ${sandbox.unrestrictedSandbox ? 'is-live' : ''}`}>
              {sandbox.unrestrictedSandbox ? '无限制已开启' : '默认沙盒'}
            </span>
          </div>
          <div className="form-row">
            <div>
              <span>无限制沙盒 (--no-sandbox)</span>
              <span className="hint">解除进程与子进程注入沙盒限制</span>
            </div>
            <input
              className="switch"
              type="checkbox"
              role="switch"
              disabled={!!busy}
              checked={proxyConfig.unrestricted_sandbox}
              onChange={(e) => onToggleSandbox(e.currentTarget.checked)}
            />
          </div>
          <div className="form-row">
            <div>
              <span>界面内状态胶囊 (V8 注入)</span>
              <span className="hint">在 Antigravity 窗口内实时显示代理/账号/沙盒</span>
            </div>
            <input
              className="switch"
              type="checkbox"
              role="switch"
              disabled={!!busy}
              checked={proxyConfig.overlay.enabled}
              onChange={(e) => onToggleOverlay(e.currentTarget.checked)}
            />
          </div>
          <div>
            <button className="button small" onClick={() => onNavigateTab('sandbox')}>更多沙盒与 UI 设置 →</button>
          </div>
        </section>
      </div>

      {running.processes.length > 0 && (
        <section className="glass-card">
          <div className="card-head">
            <h3>实时进程状态 ({running.processes.length})</h3>
          </div>
          <div className="kv-list">
            {running.processes.map((p) => (
              <div className="kv-row" key={p.pid}>
                <dt className="mono">{p.name} (PID {p.pid})</dt>
                <dd>
                  <span className={`status-pill ${p.injected ? 'is-live' : 'is-warn'}`}>
                    {p.injected ? 'SnowHaloShell.dll 已注入' : '未注入'}
                  </span>
                </dd>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
