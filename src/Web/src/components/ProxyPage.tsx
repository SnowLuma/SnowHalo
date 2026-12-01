import { useEffect, useState } from 'react';
import type { GoogleAvailabilityResult, ProxyProbeResult, SnowHaloProxyConfig, State } from '../model';
import { ActionButton } from './common/ActionButton';
import { PageHero } from './common/PageHero';
import { StatusPill } from './common/StatusPill';
import { ProxyConfigForm } from './proxy/ProxyConfigForm';
import { ProxyDiagnosticsPanel } from './proxy/ProxyDiagnosticsPanel';
import { ProxyLogViewer } from './proxy/ProxyLogViewer';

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

  return (
    <div className="page-wrap">
      <PageHero
        title="代理"
        meta={
          <StatusPill
            tone={draft.proxy.enabled ? 'live' : 'idle'}
            label={draft.proxy.enabled ? `${draft.proxy.type.toUpperCase()} ${draft.proxy.host}:${draft.proxy.port}` : '直连'}
          />
        }
        actions={
          <>
            {state.legacyPatch.hasLegacyConfig && (
              <ActionButton disabled={!!busy} onClick={() => void onImportLegacy()}>
                导入 config.json
              </ActionButton>
            )}
            <ActionButton
              disabled={!!busy}
              onClick={async () => {
                const sys = await onDetectSystemProxy();
                if (sys) setDraft({ ...draft, proxy: { ...draft.proxy, enabled: true, ...sys } });
              }}
            >
              系统代理
            </ActionButton>
            <ActionButton
              variant="solid"
              disabled={!!busy}
              loading={busy === 'save-proxy-config'}
              onClick={() => void commit()}
            >
              保存
            </ActionButton>
          </>
        }
      />

      <ProxyConfigForm
        draft={draft}
        portsText={portsText}
        targetsText={targetsText}
        onChangeDraft={setDraft}
        onChangePortsText={setPortsText}
        onChangeTargetsText={setTargetsText}
      />

      <ProxyDiagnosticsPanel
        proxy={draft.proxy}
        busy={busy}
        proxyProbe={proxyProbe}
        diag={diag}
        onProbeProxy={() => void onProbeProxy(draft.proxy)}
        onProbeGoogle={() => void onProbeGoogle()}
      />

      <ProxyLogViewer
        logs={logs}
        busy={busy}
        onRefresh={() => void onRefreshLogs()}
        onClear={() => void onClearLogs()}
      />
    </div>
  );
}
