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

      <SectionBlock title="精确代理（Electron + 后端）">
        <SwitchRow
          label="启用精确代理"
          checked={cfg.proxy.enabled}
          disabled={!!busy}
          onChange={(enabled) => void onSaveConfig({ ...cfg, proxy: { ...cfg.proxy, enabled } })}
        />

        <DrillRow
          label="节点与协议"
          mono
          summary={`${cfg.proxy.type.toUpperCase()} ${cfg.proxy.host}:${cfg.proxy.port}${cfg.proxy.type === 'socks5' ? ' · SOCKS5 自动兼容' : ''}`}
          onClick={() => onOpenSub('proxy-server')}
        />

        <DrillRow
          label="绕过与超时"
          summary={`${cfg.proxy_rules.routing.use_default_private ? '绕过内网与回环' : '不绕过内网'} · 连接超时 ${cfg.timeout.connect}ms`}
          onClick={() => onOpenSub('proxy-routing')}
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
