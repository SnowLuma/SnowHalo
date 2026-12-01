import type { GoogleAvailabilityResult, ProxyProbeResult, SnowHaloProxyConfig, State } from '../model';
import { ActionButton } from './common/ActionButton';
import { PageHero } from './common/PageHero';
import { SectionBlock } from './common/SectionBlock';
import { DrillRow } from './common/SubPage';
import { SwitchRow } from './common/SwitchRow';
import { ProxyDiagnosticsPanel } from './proxy/ProxyDiagnosticsPanel';
import type { ProxySubKind } from './proxy/ProxySubPages';

interface Props {
  state: State;
  busy: string | null;
  diag: GoogleAvailabilityResult | null;
  proxyProbe: ProxyProbeResult | null;
  onSaveConfig(cfg: SnowHaloProxyConfig): Promise<void>;
  onOpenSub(kind: ProxySubKind): void;
  onProbeProxy(): Promise<void>;
  onProbeGoogle(): Promise<void>;
}

export function NetworkPage({
  state,
  busy,
  diag,
  proxyProbe,
  onSaveConfig,
  onOpenSub,
  onProbeProxy,
  onProbeGoogle
}: Props) {
  const cfg = state.proxyConfig;
  const portsText = cfg.proxy_rules.allowed_ports.length > 0 ? cfg.proxy_rules.allowed_ports.join(', ') : '全部';

  return (
    <div className="page-wrap">
      <PageHero
        title="网络"
        actions={
          <>
            <ActionButton
              disabled={!!busy}
              loading={busy === 'probe-proxy'}
              onClick={() => void onProbeProxy()}
            >
              代理握手
            </ActionButton>
            <ActionButton
              variant="primary"
              disabled={!!busy}
              loading={busy === 'probe-google'}
              onClick={() => void onProbeGoogle()}
            >
              连通性诊断
            </ActionButton>
          </>
        }
      />

      <SectionBlock title="代理与路由">
        <SwitchRow
          label="启用透明代理"
          checked={cfg.proxy.enabled}
          disabled={!!busy}
          onChange={(enabled) => void onSaveConfig({ ...cfg, proxy: { ...cfg.proxy, enabled } })}
        />

        <DrillRow
          label="节点与认证"
          mono
          summary={`${cfg.proxy.type.toUpperCase()} ${cfg.proxy.host}:${cfg.proxy.port}${cfg.proxy.username ? ' · 已认证' : ''}`}
          onClick={() => onOpenSub('proxy-server')}
        />

        <DrillRow
          label="路由与 DNS"
          summary={`${cfg.proxy_rules.dns_mode === 'fake_ip' ? cfg.fake_ip.cidr : '直连 DNS'} · IPv6 ${cfg.proxy_rules.ipv6_mode} · 端口 ${portsText}`}
          onClick={() => onOpenSub('proxy-routing')}
        />

        <DrillRow
          label="子进程与日志级别"
          summary={`${cfg.child_injection ? (cfg.child_injection_mode === 'all' ? '全部' : `过滤 ${cfg.target_processes.length} 项`) : '关闭'} · ${cfg.log_level.toUpperCase()}`}
          onClick={() => onOpenSub('proxy-injection')}
        />
      </SectionBlock>

      <ProxyDiagnosticsPanel
        busy={busy}
        proxyProbe={proxyProbe}
        diag={diag}
        onProbeProxy={() => void onProbeProxy()}
        onProbeGoogle={() => void onProbeGoogle()}
      />
    </div>
  );
}
