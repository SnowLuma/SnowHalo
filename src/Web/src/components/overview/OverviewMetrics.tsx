import type { GoogleAvailabilityResult, State } from '../../model';

interface Props {
  state: State;
  diag: GoogleAvailabilityResult | null;
  onNavigateTab(tab: 'accounts' | 'proxy' | 'sandbox'): void;
}

export function OverviewMetrics({ state, diag, onNavigateTab }: Props) {
  const { proxyConfig, liveAccount, accounts, sandbox } = state;
  const activeAccount = accounts.find((a) => a.isCurrent);
  const proxyLabel = proxyConfig.proxy.enabled
    ? `${proxyConfig.proxy.type.toUpperCase()} ${proxyConfig.proxy.host}:${proxyConfig.proxy.port}`
    : '直连';

  const avgQuota = activeAccount?.quota?.models.length
    ? Math.round(activeAccount.quota.models.reduce((s, m) => s + m.remainingPercent, 0) / activeAccount.quota.models.length)
    : null;

  return (
    <div className="summary-strip">
      <button type="button" className="visual-block" onClick={() => onNavigateTab('proxy')}>
        <div className="visual-head">
          <span>代理</span>
          <strong className="mono">{proxyLabel}</strong>
        </div>
        <div className="seg-bar" aria-hidden="true">
          <i className={proxyConfig.proxy.enabled ? 'seg-a' : 'seg-empty'} style={{ width: '100%' }} />
        </div>
        <div className="visual-foot">
          {diag?.egress?.ok
            ? `${diag.egress.ip} · ${diag.egress.country} (${diag.egress.isDatacenter ? '机房' : 'ISP'})`
            : `${proxyConfig.fake_ip.enabled ? 'Fake-IP' : '直连 DNS'} · 子进程${proxyConfig.child_injection ? '注入' : '关闭'}`}
        </div>
      </button>

      <button type="button" className="visual-block" onClick={() => onNavigateTab('accounts')}>
        <div className="visual-head">
          <span>账号</span>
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
        <div className="visual-foot">
          {activeAccount?.quota
            ? `${activeAccount.quota.tier} · 余量 ${avgQuota ?? 100}%`
            : `已保存 ${accounts.length} 个账号`}
        </div>
      </button>

      <button type="button" className="visual-block" onClick={() => onNavigateTab('sandbox')}>
        <div className="visual-head">
          <span>代码沙盒</span>
          <strong>{sandbox.codeSandbox.isFullyUnrestricted ? '无限制' : sandbox.codeSandbox.enableTerminalSandbox ? '沙盒启用' : '自定义'}</strong>
        </div>
        <div className="seg-bar" aria-hidden="true">
          <i className={sandbox.codeSandbox.isFullyUnrestricted ? 'seg-a' : 'seg-b'} style={{ width: '100%' }} />
        </div>
        <div className="visual-foot">
          终端沙盒：{sandbox.codeSandbox.enableTerminalSandbox ? '开' : '关'} · 浮窗：{proxyConfig.overlay.enabled ? '开' : '关'}
        </div>
      </button>
    </div>
  );
}
