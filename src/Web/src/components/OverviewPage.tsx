import type { GoogleAvailabilityResult, State } from '../model';
import { ActionButton } from './common/ActionButton';
import { FilePathLink } from './common/FilePathLink';
import { PageHero } from './common/PageHero';
import { OverviewMetrics } from './overview/OverviewMetrics';

interface Props {
  state: State;
  busy: string | null;
  diag: GoogleAvailabilityResult | null;
  onLaunch(): void;
  onRestart(): void;
  onStop(): void;
  onProbeGoogle(): void;
  onNavigateTab(tab: 'app' | 'accounts' | 'processes' | 'network' | 'sandbox' | 'extensions'): void;
}

const PRESET_TITLES: Record<string, string> = {
  SNOWHALO_UNRESTRICTED: '无限制',
  AGENT_PERMISSION_PRESET_TURBO: 'Turbo',
  AGENT_PERMISSION_PRESET_AUTO: 'Auto',
  AGENT_PERMISSION_PRESET_DEFAULT: 'Default',
  AGENT_PERMISSION_PRESET_VETTED: 'Vetted',
  AGENT_PERMISSION_PRESET_REQUEST_REVIEW: 'Request Review'
};

export function OverviewPage({
  state,
  busy,
  diag,
  onLaunch,
  onRestart,
  onStop,
  onProbeGoogle,
  onNavigateTab
}: Props) {
  const { running, proxyConfig, sandbox, accounts, client, preferences } = state;
  const cs = sandbox.codeSandbox;
  const effectiveLevel =
    proxyConfig.unrestricted_sandbox && !cs.enableTerminalSandbox && cs.permissionPreset === 'AGENT_PERMISSION_PRESET_TURBO'
      ? 'SNOWHALO_UNRESTRICTED'
      : cs.permissionPreset;

  const clientPath = preferences.antigravityExecutable ?? client.executable;

  return (
    <div className="page-wrap">
      <PageHero
        title="Antigravity"
        actions={
          <>
            <ActionButton size="small" disabled={!!busy} loading={busy === 'probe-google'} onClick={onProbeGoogle}>
              诊断
            </ActionButton>
            {!running.running ? (
              <ActionButton variant="primary" disabled={!!busy} loading={busy === 'launch'} onClick={onLaunch}>
                启动
              </ActionButton>
            ) : (
              <>
                <ActionButton variant="primary" disabled={!!busy} onClick={onLaunch}>激活</ActionButton>
                <ActionButton disabled={!!busy} loading={busy === 'restart'} onClick={onRestart}>重启</ActionButton>
                <ActionButton variant="danger" disabled={!!busy} onClick={onStop}>关闭</ActionButton>
              </>
            )}
          </>
        }
      />

      <div className="overview-panel">
        <div className="summary-callout">
          <span>运行策略</span>
          <button
            type="button"
            className="profile-field-link"
            style={{ fontSize: 'clamp(24px, 2.8vw, 36px)', fontWeight: 540, letterSpacing: '-.03em' }}
            onClick={() => onNavigateTab('sandbox')}
          >
            {PRESET_TITLES[effectiveLevel] ?? effectiveLevel}
          </button>
        </div>

        <dl className="profile-fields">
          <div>
            <dt>客户端</dt>
            <dd>
              {clientPath ? (
                <FilePathLink path={clientPath} />
              ) : (
                <button type="button" className="profile-field-link muted-note" onClick={() => onNavigateTab('app')}>未定位</button>
              )}
            </dd>
          </div>
          <div>
            <dt>账号</dt>
            <dd>
              <button type="button" className="profile-field-link mono" onClick={() => onNavigateTab('accounts')}>
                {`${accounts.length} 个账号`}
              </button>
            </dd>
          </div>
          <div>
            <dt>网络</dt>
            <dd>
              <button type="button" className="profile-field-link mono" onClick={() => onNavigateTab('network')}>
                {proxyConfig.proxy.enabled
                  ? `${proxyConfig.proxy.type.toUpperCase()} ${proxyConfig.proxy.host}:${proxyConfig.proxy.port}`
                  : '直连'}
                {diag?.egress.ok ? ` · ${diag.egress.country}` : ''}
              </button>
            </dd>
          </div>
          <div>
            <dt>扩展</dt>
            <dd>
              <button type="button" className="profile-field-link" onClick={() => onNavigateTab('extensions')}>
                {[
                  proxyConfig.extensions?.markdown_context_menu !== false,
                  proxyConfig.extensions?.context_display !== false,
                  proxyConfig.extensions?.hide_voice_buttons !== false
                ].filter(Boolean).length} 项已启用
              </button>
            </dd>
          </div>
        </dl>
      </div>

      <OverviewMetrics state={state} diag={diag} onNavigateTab={onNavigateTab} />
    </div>
  );
}
