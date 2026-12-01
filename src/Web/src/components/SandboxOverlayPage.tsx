import type { SnowHaloProxyConfig, State } from '../model';

interface Props {
  state: State;
  busy: string | null;
  onSaveConfig(cfg: SnowHaloProxyConfig): Promise<void>;
  onCreateShortcut(): Promise<void>;
  onRemoveShortcut(): Promise<void>;
  onCreateAgyHelper(): Promise<void>;
}

export function SandboxOverlayPage({
  state,
  busy,
  onSaveConfig,
  onCreateShortcut,
  onRemoveShortcut,
  onCreateAgyHelper
}: Props) {
  const { proxyConfig, sandbox } = state;

  return (
    <div className="page-wrap">
      <section className="hero-banner">
        <div className="hero-title">
          <h1>无限制沙盒与界面内 UI</h1>
          <div className="hero-meta">
            <span>解除 Electron / Chromium 进程沙盒限制，并在 Antigravity 窗口内嵌入实时状态胶囊</span>
          </div>
        </div>
      </section>

      <div className="card-grid">
        <section className="glass-card">
          <div className="card-head">
            <h3>无限制沙盒策略</h3>
            <span className={`status-pill ${proxyConfig.unrestricted_sandbox ? 'is-live' : ''}`}>
              {proxyConfig.unrestricted_sandbox ? '已开启' : '未开启'}
            </span>
          </div>

          <div className="form-row">
            <div>
              <span>无限制沙盒启动参数 (--no-sandbox)</span>
              <span className="hint">启动 Antigravity.exe 时附加 --no-sandbox 与 --disable-features=NetworkServiceSandbox</span>
            </div>
            <input
              className="switch"
              type="checkbox"
              role="switch"
              disabled={!!busy}
              checked={proxyConfig.unrestricted_sandbox}
              onChange={(e) => void onSaveConfig({ ...proxyConfig, unrestricted_sandbox: e.currentTarget.checked })}
            />
          </div>

          <div className="form-row">
            <div>
              <span>子进程无限制注入继承</span>
              <span className="hint">language_server.exe / node.exe / agy.exe 自动继承代理与无限制环境</span>
            </div>
            <input
              className="switch"
              type="checkbox"
              role="switch"
              disabled={!!busy}
              checked={proxyConfig.child_injection}
              onChange={(e) => void onSaveConfig({ ...proxyConfig, child_injection: e.currentTarget.checked })}
            />
          </div>

          <dl className="kv-list">
            <div className="kv-row">
              <dt>本地设备 UUID</dt>
              <dd className="mono">{sandbox.installationUuid ?? '未检测到'}</dd>
            </div>
            <div className="kv-row">
              <dt>最近使用模型</dt>
              <dd className="mono">{sandbox.lastSelectedModel ?? '-'}</dd>
            </div>
            <div className="kv-row">
              <dt>桌面直达快捷方式</dt>
              <dd>{sandbox.shortcutExists ? '已创建' : '未创建'}</dd>
            </div>
          </dl>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="button primary small" disabled={!!busy} onClick={() => void onCreateShortcut()}>
              {sandbox.shortcutExists ? '更新桌面快捷方式' : '创建桌面快捷方式'}
            </button>
            {sandbox.shortcutExists && (
              <button className="button danger small" disabled={!!busy} onClick={() => void onRemoveShortcut()}>
                移除快捷方式
              </button>
            )}
            <button className="button outline small" disabled={!!busy} onClick={() => void onCreateAgyHelper()}>
              {sandbox.agyHelperExists ? '更新 agy-unrestricted.cmd' : '生成 agy 无限制启动脚本'}
            </button>
          </div>
          {sandbox.agyHelperExists && <p className="path" title={sandbox.agyHelperPath}>{sandbox.agyHelperPath}</p>}
        </section>

        <section className="glass-card">
          <div className="card-head">
            <h3>界面内 UI 显示 (V8 注入胶囊)</h3>
            <input
              className="switch"
              type="checkbox"
              role="switch"
              disabled={!!busy}
              checked={proxyConfig.overlay.enabled}
              onChange={(e) =>
                void onSaveConfig({
                  ...proxyConfig,
                  overlay: { ...proxyConfig.overlay, enabled: e.currentTarget.checked }
                })
              }
            />
          </div>
          <p className="card-sub">
            通过 SnowHaloShell.dll 向 Antigravity 主窗口的 V8 / Electron 上下文注入轻量胶囊浮窗，实时展示代理状态、当前账号与无限制沙盒标记，点击即可展开详情或快速拉起 SnowHalo。
          </p>

          <label>
            浮窗停靠位置
            <select
              disabled={!!busy}
              value={proxyConfig.overlay.position}
              onChange={(e) =>
                void onSaveConfig({
                  ...proxyConfig,
                  overlay: {
                    ...proxyConfig.overlay,
                    position: e.currentTarget.value as 'top-right' | 'top-left' | 'bottom-right'
                  }
                })
              }
            >
              <option value="top-right">右上角顶栏左侧 (默认)</option>
              <option value="top-left">左上角标题栏旁</option>
              <option value="bottom-right">右下角状态栏上方</option>
            </select>
          </label>

          <div style={{ padding: '14px 16px', borderRadius: 8, background: '#141d24', color: '#e6f1f5', display: 'grid', gap: 8 }}>
            <span style={{ fontSize: 11, color: '#94a3b8' }}>Antigravity 界面内实时预览：</span>
            <div style={{ display: 'flex', justifyContent: proxyConfig.overlay.position === 'top-left' ? 'flex-start' : 'flex-end' }}>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  height: 26,
                  padding: '0 10px',
                  borderRadius: 999,
                  border: '1px solid rgba(148,163,184,0.3)',
                  background: 'rgba(24,33,42,0.85)',
                  fontSize: 12,
                  opacity: proxyConfig.overlay.enabled ? 1 : 0.4
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: proxyConfig.proxy.enabled ? '#2dd4bf' : '#fbbf24'
                  }}
                />
                <strong>
                  {proxyConfig.proxy.enabled
                    ? `${proxyConfig.proxy.type.toUpperCase()} ${proxyConfig.proxy.host}:${proxyConfig.proxy.port}`
                    : '直连模式'}
                </strong>
                <span style={{ opacity: 0.45 }}>·</span>
                <span>{proxyConfig.overlay.account_email || state.liveAccount.email || '未绑定账号'}</span>
                {proxyConfig.unrestricted_sandbox && (
                  <span style={{ padding: '1px 6px', borderRadius: 4, background: 'rgba(45,212,191,0.16)', color: '#5eead4', fontSize: 11 }}>
                    无限制
                  </span>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
