import type { GoogleAvailabilityResult, State } from '../../model';

interface Props {
  state: State;
  diag: GoogleAvailabilityResult | null;
  onNavigateTab(tab: 'accounts' | 'proxy'): void;
  onOpenSandbox(): void;
}

export function OverviewMetrics({ state, diag, onNavigateTab, onOpenSandbox }: Props) {
  const { proxyConfig, liveAccount, accounts, sandbox, running } = state;
  const activeAccount = accounts.find((a) => a.isCurrent);
  const cs = sandbox.codeSandbox;

  const proxyLabel = proxyConfig.proxy.enabled
    ? `${proxyConfig.proxy.type.toUpperCase()} ${proxyConfig.proxy.host}:${proxyConfig.proxy.port}`
    : '直连';

  const avgQuota = activeAccount?.quota?.models.length
    ? Math.round(activeAccount.quota.models.reduce((s, m) => s + m.remainingPercent, 0) / activeAccount.quota.models.length)
    : null;

  const sandboxLabel =
    proxyConfig.unrestricted_sandbox && !cs.enableTerminalSandbox && cs.permissionPreset === 'AGENT_PERMISSION_PRESET_TURBO'
      ? '无限制'
      : cs.enableTerminalSandbox
        ? '终端沙盒'
        : '自定义';

  const totalProcs = running.processes.length;
  const injectedProcs = running.processes.filter((p) => p.injected).length;
  const injectedPct = totalProcs > 0 ? Math.round((injectedProcs / totalProcs) * 100) : 0;

  return (
    <div className="summary-strip">
      <button type="button" className="visual-block" onClick={() => onNavigateTab('proxy')}>
        <div className="visual-head">
          <span>代理与路由</span>
          <strong className="mono">{proxyLabel}</strong>
        </div>
        <div className="seg-bar" aria-hidden="true">
          {proxyConfig.proxy.enabled ? (
            <>
              <i className="seg-a" style={{ width: '50%' }} />
              <i className="seg-b" style={{ width: '25%' }} />
              <i className={proxyConfig.child_injection ? 'seg-c' : 'seg-empty'} style={{ width: '25%' }} />
            </>
          ) : (
            <i className="seg-empty" style={{ width: '100%' }} />
          )}
        </div>
        <div className="visual-legend">
          <span><em className={proxyConfig.proxy.enabled ? 'seg-a' : 'seg-empty'} />{proxyConfig.proxy_rules.dns_mode === 'fake_ip' ? 'Fake-IP' : '直连 DNS'}</span>
          <span><em className="seg-b" />IPv6 {proxyConfig.proxy_rules.ipv6_mode}</span>
          <span>
            <em className={diag?.egress.ok ? 'seg-c' : 'seg-empty'} />
            {diag?.egress.ok
              ? `${diag.egress.country} (${diag.egress.isDatacenter ? '机房' : 'ISP'})`
              : `端口 ${proxyConfig.proxy_rules.allowed_ports.length || '全部'}`}
          </span>
        </div>
      </button>

      <button type="button" className="visual-block" onClick={() => onNavigateTab('accounts')}>
        <div className="visual-head">
          <span>账号与配额</span>
          <strong className="mono">{liveAccount.email ?? '未登录'}</strong>
        </div>
        <div className="seg-bar" aria-hidden="true">
          {avgQuota !== null ? (
            <>
              <i className="seg-a" style={{ width: `${avgQuota}%` }} />
              <i className="seg-empty" style={{ width: `${100 - avgQuota}%` }} />
            </>
          ) : (
            <i className={liveAccount.signedIn ? 'seg-b' : 'seg-empty'} style={{ width: '100%' }} />
          )}
        </div>
        <div className="visual-legend">
          <span><em className={liveAccount.signedIn ? 'seg-a' : 'seg-empty'} />{activeAccount?.quota ? activeAccount.quota.tier : (liveAccount.authMethod ?? '未捕获')}</span>
          <span><em className="seg-b" />已存 {accounts.length} 个</span>
          {avgQuota !== null && <span><em className="seg-c" />余量 {avgQuota}%</span>}
        </div>
      </button>

      <button type="button" className="visual-block" onClick={onOpenSandbox}>
        <div className="visual-head">
          <span>代码沙盒与注入</span>
          <strong>{sandboxLabel}</strong>
        </div>
        <div className="seg-bar" aria-hidden="true">
          {totalProcs > 0 ? (
            <>
              <i className="seg-a" style={{ width: `${injectedPct}%` }} />
              <i className="seg-empty" style={{ width: `${100 - injectedPct}%` }} />
            </>
          ) : (
            <>
              <i className={proxyConfig.unrestricted_sandbox ? 'seg-a' : 'seg-empty'} style={{ width: '50%' }} />
              <i className={!cs.enableTerminalSandbox ? 'seg-b' : 'seg-empty'} style={{ width: '50%' }} />
            </>
          )}
        </div>
        <div className="visual-legend">
          <span><em className={proxyConfig.unrestricted_sandbox ? 'seg-a' : 'seg-empty'} />旁路 {proxyConfig.unrestricted_sandbox ? '开' : '关'}</span>
          <span><em className={!cs.enableTerminalSandbox ? 'seg-b' : 'seg-empty'} />终端沙盒 {cs.enableTerminalSandbox ? '开' : '关'}</span>
          <span><em className={injectedProcs > 0 ? 'seg-c' : 'seg-empty'} />注入 {injectedProcs}/{totalProcs}</span>
        </div>
      </button>
    </div>
  );
}
