import type { CodeSandboxSettings, GoogleAvailabilityResult, SnowHaloProxyConfig, State } from '../model';
import { ActionButton } from './common/ActionButton';
import { FilePathLink } from './common/FilePathLink';
import { PageHero } from './common/PageHero';
import { SectionBlock } from './common/SectionBlock';
import { SettingRow } from './common/SettingRow';
import { StatusPill } from './common/StatusPill';
import { DrillRow } from './common/SubPage';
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
  onNavigateTab(tab: 'accounts' | 'proxy' | 'logs'): void;
  onOpenSandbox(): void;
  onSaveProxyConfig(next: SnowHaloProxyConfig): Promise<void>;
  onSaveCodeSandbox(next: CodeSandboxSettings): Promise<void>;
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
  onNavigateTab,
  onOpenSandbox,
  onSaveProxyConfig,
  onSaveCodeSandbox
}: Props) {
  const { running, proxyConfig, sandbox, liveAccount, accounts, client, preferences } = state;
  const cs = sandbox.codeSandbox;
  const effectiveLevel =
    proxyConfig.unrestricted_sandbox && !cs.enableTerminalSandbox && cs.permissionPreset === 'AGENT_PERMISSION_PRESET_TURBO'
      ? 'SNOWHALO_UNRESTRICTED'
      : cs.permissionPreset;

  const clientPath = preferences.antigravityExecutable ?? client.executable;
  const currentAcc = accounts.find((a) => a.isCurrent);
  const portsSummary = proxyConfig.proxy_rules.allowed_ports.length ? proxyConfig.proxy_rules.allowed_ports.join(', ') : '全部';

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
            <ActionButton variant="primary" disabled={!!busy} loading={busy === 'launch'} onClick={onLaunch}>
              启动
            </ActionButton>
          ) : (
            <>
              <ActionButton variant="primary" disabled={!!busy} onClick={onLaunch}>激活</ActionButton>
              <ActionButton disabled={!!busy} loading={busy === 'restart'} onClick={onRestart}>
                重启
              </ActionButton>
              <ActionButton variant="danger" disabled={!!busy} onClick={onStop}>关闭</ActionButton>
            </>
          )
        }
      />

      <div className="overview-panel">
        <div className="summary-callout">
          <span>当前沙盒模式</span>
          <strong>{PRESET_TITLES[effectiveLevel] ?? effectiveLevel}</strong>
          <span className="summary-callout-sub">
            {proxyConfig.unrestricted_sandbox ? '桌面旁路已开启 · 不隔离 UI' : '桌面隔离未旁路'}
          </span>
          <ActionButton variant="primary" size="small" style={{ marginLeft: -8 }} onClick={onOpenSandbox}>
            编辑沙盒策略 ›
          </ActionButton>
        </div>

        <dl className="profile-fields">
          <div>
            <dt>客户端</dt>
            <dd>{clientPath ? <FilePathLink path={clientPath} /> : <span className="muted-note">未检测到</span>}</dd>
          </div>
          <div>
            <dt>当前账号</dt>
            <dd className="mono">
              {liveAccount.email ?? '未登录'}
              {currentAcc?.quota ? ` · ${currentAcc.quota.tier}` : ''}
            </dd>
          </div>
          <div>
            <dt>代理链路</dt>
            <dd className="mono">
              {proxyConfig.proxy.enabled
                ? `${proxyConfig.proxy.type.toUpperCase()} ${proxyConfig.proxy.host}:${proxyConfig.proxy.port} · ${proxyConfig.proxy_rules.dns_mode === 'fake_ip' ? proxyConfig.fake_ip.cidr : '直连 DNS'} · 端口 ${portsSummary}`
                : '直连'}
            </dd>
          </div>
          <div>
            <dt>子进程注入</dt>
            <dd>
              {proxyConfig.child_injection
                ? (proxyConfig.child_injection_mode === 'all' ? '全部子进程' : `过滤 (${proxyConfig.target_processes.length} 个目标)`)
                : '关闭'}
            </dd>
          </div>
          <div>
            <dt>沙盒配置</dt>
            <dd><FilePathLink path={sandbox.geminiConfigPath} /></dd>
          </div>
        </dl>
      </div>

      <OverviewMetrics
        state={state}
        diag={diag}
        onNavigateTab={onNavigateTab}
        onOpenSandbox={onOpenSandbox}
      />

      <div className="split-sections">
        <SectionBlock title="核心控制">
          <SwitchRow
            label="透明代理"
            hint={proxyConfig.proxy.enabled ? `${proxyConfig.proxy.type.toUpperCase()} ${proxyConfig.proxy.host}:${proxyConfig.proxy.port}` : undefined}
            checked={proxyConfig.proxy.enabled}
            disabled={!!busy}
            onChange={(enabled) => void onSaveProxyConfig({ ...proxyConfig, proxy: { ...proxyConfig.proxy, enabled } })}
          />
          <SwitchRow
            label="子进程注入"
            checked={proxyConfig.child_injection}
            disabled={!!busy}
            onChange={(checked) => void onSaveProxyConfig({ ...proxyConfig, child_injection: checked })}
          />
          <div className="field-row">
            <span className="field-label">连通性诊断</span>
            <div className="field-control">
              <span className="muted-note">{diag ? diag.antigravity.detail : '未检测'}</span>
              <ActionButton variant="primary" size="small" disabled={!!busy} loading={busy === 'probe-google'} onClick={onProbeGoogle}>
                检测
              </ActionButton>
            </div>
          </div>
        </SectionBlock>

        <SectionBlock title="代码沙盒">
          <SettingRow label="沙盒等级">
            <select
              disabled={!!busy}
              value={effectiveLevel}
              onChange={(e) => {
                const val = e.currentTarget.value as CodeSandboxSettings['permissionPreset'];
                const next: CodeSandboxSettings =
                  val === 'SNOWHALO_UNRESTRICTED'
                    ? {
                        ...cs,
                        enableTerminalSandbox: false,
                        permissionPreset: 'SNOWHALO_UNRESTRICTED',
                        autoExecutionPolicy: 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER',
                        artifactReviewMode: 'ARTIFACT_REVIEW_MODE_TURBO',
                        browserJsExecutionPolicy: 'BROWSER_JS_EXECUTION_POLICY_TURBO'
                      }
                    : {
                        ...cs,
                        enableTerminalSandbox: val !== 'AGENT_PERMISSION_PRESET_TURBO' && val !== 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW',
                        permissionPreset: val
                      };
                void onSaveCodeSandbox(next);
              }}
            >
              <option value="SNOWHALO_UNRESTRICTED">无限制（直通桌面）</option>
              <option value="AGENT_PERMISSION_PRESET_TURBO">Turbo（原生）</option>
              <option value="AGENT_PERMISSION_PRESET_AUTO">Auto</option>
              <option value="AGENT_PERMISSION_PRESET_DEFAULT">Default</option>
              <option value="AGENT_PERMISSION_PRESET_VETTED">Vetted</option>
              <option value="AGENT_PERMISSION_PRESET_REQUEST_REVIEW">Request Review</option>
            </select>
          </SettingRow>

          <SwitchRow
            label="旁路隔离"
            checked={proxyConfig.unrestricted_sandbox}
            disabled={!!busy}
            onChange={(checked) => void onSaveProxyConfig({ ...proxyConfig, unrestricted_sandbox: checked })}
          />

          <DrillRow
            label="沙盒策略与白名单"
            summary={`终端 ${cs.enableTerminalSandbox ? '开' : '关'} · 白名单 ${cs.allowGrants.length} 项`}
            onClick={onOpenSandbox}
          />

          <DrillRow
            label="代理运行日志"
            summary={`级别 ${proxyConfig.log_level.toUpperCase()}`}
            onClick={() => onNavigateTab('logs')}
          />
        </SectionBlock>
      </div>

      <ProcessList processes={running.processes} />
    </div>
  );
}
