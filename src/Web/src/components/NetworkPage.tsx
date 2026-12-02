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
              测试本地代理
            </ActionButton>
            <ActionButton
              variant="primary"
              disabled={!!busy}
              loading={busy === 'probe-google'}
              onClick={() => void onProbeGoogle()}
            >
              检测服务连通性
            </ActionButton>
          </>
        }
      />

      <SectionBlock title="代理设置">
        <SwitchRow
          label="启用代理"
          checked={cfg.proxy.enabled}
          disabled={!!busy}
          onChange={(enabled) => void onSaveConfig({ ...cfg, proxy: { ...cfg.proxy, enabled } })}
        />

        <DrillRow
          label="服务器地址"
          mono
          summary={cfg.proxy.host && cfg.proxy.port > 0 ? `${cfg.proxy.type.toUpperCase()} · ${cfg.proxy.host}:${cfg.proxy.port}` : '未配置'}
          onClick={() => onOpenSub('proxy-server')}
        />

        <DrillRow
          label="绕过与超时"
          summary={`${cfg.proxy_rules.routing.use_default_private ? '绕过本地与局域网' : '全部走代理'} · 超时 ${cfg.timeout.connect} ms`}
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
