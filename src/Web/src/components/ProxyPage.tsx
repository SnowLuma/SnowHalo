import { useEffect, useState } from 'react';
import type { GoogleAvailabilityResult, ProxyProbeResult, SnowHaloProxyConfig, State } from '../model';

interface Props {
  state: State;
  busy: string | null;
  diag: GoogleAvailabilityResult | null;
  proxyProbe: ProxyProbeResult | null;
  logs: string[];
  onSaveConfig(cfg: SnowHaloProxyConfig): Promise<void>;
  onImportLegacy(): Promise<void>;
  onDetectSystemProxy(): Promise<{ type: 'socks5' | 'http'; host: string; port: number } | undefined>;
  onProbeProxy(proxy: SnowHaloProxyConfig['proxy']): Promise<void>;
  onProbeGoogle(): Promise<void>;
  onRefreshLogs(): Promise<void>;
  onClearLogs(): Promise<void>;
}

export function ProxyPage({
  state,
  busy,
  diag,
  proxyProbe,
  logs,
  onSaveConfig,
  onImportLegacy,
  onDetectSystemProxy,
  onProbeProxy,
  onProbeGoogle,
  onRefreshLogs,
  onClearLogs
}: Props) {
  const [draft, setDraft] = useState<SnowHaloProxyConfig>(state.proxyConfig);
  const [portsText, setPortsText] = useState(state.proxyConfig.proxy_rules.allowed_ports.join(', '));
  const [targetsText, setTargetsText] = useState(state.proxyConfig.target_processes.join(', '));
  const [logFilter, setLogFilter] = useState('');
  const [levelFilter, setLevelFilter] = useState('ALL');

  useEffect(() => {
    setDraft(state.proxyConfig);
    setPortsText(state.proxyConfig.proxy_rules.allowed_ports.join(', '));
    setTargetsText(state.proxyConfig.target_processes.join(', '));
  }, [state.proxyConfig]);

  useEffect(() => {
    void onRefreshLogs();
  }, []);

  const commit = async () => {
    const allowed_ports = portsText
      .split(/[\s,]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0 && n <= 65535);
    const target_processes = targetsText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    await onSaveConfig({
      ...draft,
      target_processes,
      proxy_rules: { ...draft.proxy_rules, allowed_ports }
    });
  };

  const filteredLogs = logs.filter((line) => {
    if (levelFilter !== 'ALL' && !line.includes(`[${levelFilter}]`)) return false;
    if (logFilter && !line.toLowerCase().includes(logFilter.toLowerCase())) return false;
    return true;
  });

  return (
    <div className="page-wrap">
      <section className="hero-banner">
        <div className="hero-title">
          <h1>免 TUN 透明代理与诊断</h1>
          <div className="hero-meta">
            <span>基于 SnowHaloShell.dll WinSock2 / ConnectEx / Fake-IP 注入，无需全局 TUN 与管理员权限</span>
          </div>
        </div>
        <div className="hero-actions">
          {state.legacyPatch.hasLegacyConfig && (
            <button className="button outline" disabled={!!busy} onClick={() => void onImportLegacy()}>
              从 antigravity-proxy 导入
            </button>
          )}
          <button
            className="button outline"
            disabled={!!busy}
            onClick={async () => {
              const sys = await onDetectSystemProxy();
              if (sys) setDraft({ ...draft, proxy: { ...draft.proxy, enabled: true, ...sys } });
            }}
          >
            读取系统代理
          </button>
          <button className="button primary" disabled={!!busy} onClick={() => void commit()}>
            {busy === 'save-proxy-config' && <span className="spinner" />}
            保存并热生效
          </button>
        </div>
      </section>

      <section className="glass-card">
        <div className="card-head">
          <h3>上游代理服务器</h3>
          <input
            className="switch"
            type="checkbox"
            role="switch"
            checked={draft.proxy.enabled}
            onChange={(e) => setDraft({ ...draft, proxy: { ...draft.proxy, enabled: e.currentTarget.checked } })}
          />
        </div>
        <div className="form-grid">
          <label>
            代理协议
            <select
              value={draft.proxy.type}
              onChange={(e) => setDraft({ ...draft, proxy: { ...draft.proxy, type: e.currentTarget.value as 'socks5' | 'http' } })}
            >
              <option value="socks5">SOCKS5 (支持 Fake-IP 远程解析)</option>
              <option value="http">HTTP CONNECT</option>
            </select>
          </label>
          <label>
            主机地址
            <input
              className="mono"
              value={draft.proxy.host}
              onChange={(e) => setDraft({ ...draft, proxy: { ...draft.proxy, host: e.currentTarget.value } })}
              placeholder="127.0.0.1"
            />
          </label>
          <label>
            端口
            <input
              type="number"
              className="mono"
              min={1}
              max={65535}
              value={draft.proxy.port}
              onChange={(e) => setDraft({ ...draft, proxy: { ...draft.proxy, port: Number(e.currentTarget.value) || 7890 } })}
            />
          </label>
          <label>
            用户名（可选）
            <input
              value={draft.proxy.username}
              onChange={(e) => setDraft({ ...draft, proxy: { ...draft.proxy, username: e.currentTarget.value } })}
            />
          </label>
          <label>
            密码（可选）
            <input
              type="password"
              value={draft.proxy.password}
              onChange={(e) => setDraft({ ...draft, proxy: { ...draft.proxy, password: e.currentTarget.value } })}
            />
          </label>
        </div>
      </section>

      <section className="glass-card">
        <div className="card-head">
          <h3>路由规则、Fake-IP 与子进程继承</h3>
        </div>
        <div className="form-grid">
          <label>
            DNS 解析模式
            <select
              value={draft.proxy_rules.dns_mode}
              onChange={(e) =>
                setDraft({ ...draft, proxy_rules: { ...draft.proxy_rules, dns_mode: e.currentTarget.value as 'fake_ip' | 'direct' } })
              }
            >
              <option value="fake_ip">Fake-IP (代理远程解析，防污染)</option>
              <option value="direct">直连 DNS</option>
            </select>
          </label>
          <label>
            Fake-IP 网段
            <input
              className="mono"
              value={draft.fake_ip.cidr}
              onChange={(e) => setDraft({ ...draft, fake_ip: { ...draft.fake_ip, cidr: e.currentTarget.value } })}
            />
          </label>
          <label>
            IPv6 处理策略
            <select
              value={draft.proxy_rules.ipv6_mode}
              onChange={(e) =>
                setDraft({ ...draft, proxy_rules: { ...draft.proxy_rules, ipv6_mode: e.currentTarget.value as 'proxy' | 'direct' | 'block' } })
              }
            >
              <option value="proxy">走代理 (proxy)</option>
              <option value="direct">直连 (direct)</option>
              <option value="block">阻止 (block)</option>
            </select>
          </label>
          <label>
            允许代理端口（留空为全部）
            <input className="mono" value={portsText} onChange={(e) => setPortsText(e.currentTarget.value)} placeholder="80, 443" />
          </label>
          <label>
            子进程注入模式
            <select
              value={draft.child_injection_mode}
              onChange={(e) => setDraft({ ...draft, child_injection_mode: e.currentTarget.value as 'filtered' | 'all' })}
            >
              <option value="filtered">按目标进程列表过滤 (推荐)</option>
              <option value="all">注入所有子进程</option>
            </select>
          </label>
          <label>
            日志级别
            <select value={draft.log_level} onChange={(e) => setDraft({ ...draft, log_level: e.currentTarget.value })}>
              <option value="info">Info</option>
              <option value="debug">Debug</option>
              <option value="warn">Warn</option>
              <option value="error">Error</option>
              <option value="off">关闭</option>
            </select>
          </label>
        </div>

        <label style={{ marginTop: 4 }}>
          目标注入进程列表
          <input className="mono" value={targetsText} onChange={(e) => setTargetsText(e.currentTarget.value)} />
        </label>

        <div className="form-row">
          <span>绕过内网与回环地址（127.0.0.1 / LAN 直连，保障本地 gRPC 稳定）</span>
          <input
            className="switch"
            type="checkbox"
            role="switch"
            checked={draft.proxy_rules.routing.use_default_private}
            onChange={(e) =>
              setDraft({
                ...draft,
                proxy_rules: {
                  ...draft.proxy_rules,
                  routing: { ...draft.proxy_rules.routing, use_default_private: e.currentTarget.checked }
                }
              })
            }
          />
        </div>
        <div className="form-row">
          <span>记录流量连接日志</span>
          <input
            className="switch"
            type="checkbox"
            role="switch"
            checked={draft.traffic_logging}
            onChange={(e) => setDraft({ ...draft, traffic_logging: e.currentTarget.checked })}
          />
        </div>
      </section>

      <section className="glass-card">
        <div className="card-head">
          <h3>三层连通性与出口检测</h3>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="button outline small" disabled={!!busy} onClick={() => void onProbeProxy(draft.proxy)}>
              {busy === 'probe-proxy' ? '握手中…' : '测试代理握手'}
            </button>
            <button className="button primary small" disabled={!!busy} onClick={() => void onProbeGoogle()}>
              {busy === 'probe-google' ? '检测中…' : '检测 Google / Antigravity'}
            </button>
          </div>
        </div>
        {proxyProbe && (
          <div className={`status-pill ${proxyProbe.ok ? 'is-live' : 'is-bad'}`}>
            {proxyProbe.message}
          </div>
        )}
        {diag && (
          <div className="card-grid">
            <div className="glass-card">
              <div className="card-head">
                <strong>出口 IP ({diag.egress.via})</strong>
                <span className={`status-pill ${diag.egress.ok ? (diag.egress.isDatacenter ? 'is-warn' : 'is-live') : 'is-bad'}`}>
                  {diag.egress.ok ? (diag.egress.isDatacenter ? '机房 IP' : '住宅/ISP') : '失败'}
                </span>
              </div>
              <div className="card-sub mono">
                {diag.egress.ok ? `${diag.egress.ip} · ${diag.egress.country} ${diag.egress.city} · ${diag.egress.asn} ${diag.egress.orgName}` : diag.egress.error}
              </div>
            </div>
            <div className="glass-card">
              <div className="card-head">
                <strong>Google 网络层</strong>
                <span className={`status-pill ${diag.network.state === 'ok' ? 'is-live' : 'is-bad'}`}>{diag.network.reason}</span>
              </div>
              <div className="card-sub">{diag.network.detail}</div>
            </div>
            <div className="glass-card">
              <div className="card-head">
                <strong>Gemini API 区域闸门</strong>
                <span className={`status-pill ${diag.geminiApi.state === 'ok' ? 'is-live' : diag.geminiApi.state === 'blocked' ? 'is-bad' : 'is-warn'}`}>
                  {diag.geminiApi.reason}
                </span>
              </div>
              <div className="card-sub">{diag.geminiApi.detail}</div>
            </div>
            <div className="glass-card">
              <div className="card-head">
                <strong>Antigravity 后端链路</strong>
                <span className={`status-pill ${diag.antigravity.state === 'ok' ? 'is-live' : diag.antigravity.state === 'blocked' ? 'is-bad' : 'is-warn'}`}>
                  {diag.antigravity.reason}
                </span>
              </div>
              <div className="card-sub">{diag.antigravity.detail}</div>
            </div>
          </div>
        )}
      </section>

      <section className="glass-card">
        <div className="card-head">
          <h3>实时代理与注入日志</h3>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <select style={{ width: 96, marginTop: 0, minHeight: 28 }} value={levelFilter} onChange={(e) => setLevelFilter(e.currentTarget.value)}>
              <option value="ALL">全部</option>
              <option value="INFO">INFO</option>
              <option value="WARN">WARN</option>
              <option value="ERROR">ERROR</option>
              <option value="DEBUG">DEBUG</option>
            </select>
            <input
              style={{ width: 170, marginTop: 0, minHeight: 28 }}
              placeholder="关键字过滤…"
              value={logFilter}
              onChange={(e) => setLogFilter(e.currentTarget.value)}
            />
            <button className="button outline small" disabled={!!busy} onClick={() => void onRefreshLogs()}>刷新</button>
            <button className="button danger small" disabled={!!busy} onClick={() => void onClearLogs()}>清空</button>
          </div>
        </div>
        <div className="log-box">
          {filteredLogs.length > 0 ? filteredLogs.join('\n') : '暂无日志（通过 SnowHalo 启动 Antigravity 后将实时输出连接与注入日志）。'}
        </div>
      </section>
    </div>
  );
}
