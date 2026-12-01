import type { GoogleAvailabilityResult, State } from '../model';
import { ActionButton } from './common/ActionButton';
import { PageHero } from './common/PageHero';
import { SectionBlock } from './common/SectionBlock';
import { StatusPill } from './common/StatusPill';
import { SwitchRow } from './common/SwitchRow';
import { OverviewMetrics } from './overview/OverviewMetrics';
import { ProcessList } from './overview/ProcessList';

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
  onToggleUnrestrictedSandbox(enabled: boolean): void;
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
  onToggleUnrestrictedSandbox,
  onToggleOverlay
}: Props) {
  const { running, proxyConfig, sandbox } = state;

  return (
    <div className="page-wrap">
      <PageHero
        title="Antigravity"
        meta={
          <StatusPill
            tone={running.running ? (running.shellInjected ? 'live' : 'warn') : 'idle'}
            label={
              running.running
                ? running.shellInjected
                  ? `运行中 · PID ${running.mainPid ?? '-'}`
                  : '运行中 · 未注入'
                : '未运行'
            }
          />
        }
        actions={
          !running.running ? (
            <ActionButton variant="solid" disabled={!!busy} loading={busy === 'launch'} onClick={onLaunch}>
              启动
            </ActionButton>
          ) : (
            <>
              <ActionButton variant="solid" disabled={!!busy} onClick={onLaunch}>激活</ActionButton>
              <ActionButton variant="primary" disabled={!!busy} loading={busy === 'restart'} onClick={onRestart}>
                重启
              </ActionButton>
              <ActionButton variant="danger" disabled={!!busy} onClick={onStop}>关闭</ActionButton>
            </>
          )
        }
      />

      <OverviewMetrics state={state} diag={diag} onNavigateTab={onNavigateTab} />

      <SectionBlock title="常用开关">
        <SwitchRow
          label="透明代理"
          hint={`${proxyConfig.proxy.type.toUpperCase()} ${proxyConfig.proxy.host}:${proxyConfig.proxy.port}`}
          checked={proxyConfig.proxy.enabled}
          disabled={!!busy}
          onChange={onToggleProxy}
        />
        <SwitchRow
          label="无限制代码沙盒"
          checked={sandbox.codeSandbox.isFullyUnrestricted}
          disabled={!!busy}
          onChange={onToggleUnrestrictedSandbox}
        />
        <SwitchRow
          label="界面内浮窗"
          checked={proxyConfig.overlay.enabled}
          disabled={!!busy}
          onChange={onToggleOverlay}
        />
        <div className="field-row">
          <span className="field-label">连通性诊断</span>
          <div className="field-control">
            <span className="card-sub">{diag ? diag.antigravity.detail : '未检测'}</span>
            <ActionButton variant="primary" size="small" disabled={!!busy} loading={busy === 'probe-google'} onClick={onProbeGoogle}>
              检测
            </ActionButton>
          </div>
        </div>
      </SectionBlock>

      <ProcessList processes={running.processes} />
    </div>
  );
}
