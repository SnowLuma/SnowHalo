import type { LiveAccount, SnowHaloProxyConfig } from '../../model';
import { SectionBlock } from '../common/SectionBlock';
import { SettingRow } from '../common/SettingRow';
import { SwitchRow } from '../common/SwitchRow';

interface Props {
  proxyConfig: SnowHaloProxyConfig;
  liveAccount: LiveAccount;
  busy: string | null;
  onSaveProxyConfig(next: SnowHaloProxyConfig): Promise<void>;
}

export function OverlaySection({ proxyConfig, liveAccount, busy, onSaveProxyConfig }: Props) {
  const email = proxyConfig.overlay.account_email || liveAccount.email || '未登录';
  const proxyLabel = proxyConfig.proxy.enabled
    ? `${proxyConfig.proxy.type.toUpperCase()} ${proxyConfig.proxy.host}:${proxyConfig.proxy.port}`
    : '直连';

  return (
    <SectionBlock title="界面内浮窗">
      <SwitchRow
        label="启用浮窗"
        checked={proxyConfig.overlay.enabled}
        disabled={!!busy}
        onChange={(enabled) =>
          void onSaveProxyConfig({ ...proxyConfig, overlay: { ...proxyConfig.overlay, enabled } })
        }
      />

      <SettingRow label="位置">
        <select
          disabled={!!busy}
          value={proxyConfig.overlay.position}
          onChange={(e) =>
            void onSaveProxyConfig({
              ...proxyConfig,
              overlay: {
                ...proxyConfig.overlay,
                position: e.currentTarget.value as 'top-right' | 'top-left' | 'bottom-right'
              }
            })
          }
        >
          <option value="top-right">右上角</option>
          <option value="top-left">左上角</option>
          <option value="bottom-right">右下角</option>
        </select>
      </SettingRow>

      <div className="field-row" style={{ alignItems: 'start' }}>
        <span className="field-label">预览</span>
        <div className="overlay-preview" style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: proxyConfig.overlay.position === 'top-left' ? 'flex-start' : 'flex-end' }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                height: 24,
                padding: '0 10px',
                borderRadius: 999,
                border: '1px solid rgba(148,163,184,0.3)',
                background: 'rgba(18,25,32,0.85)',
                fontSize: 11.5,
                opacity: proxyConfig.overlay.enabled ? 1 : 0.4
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: proxyConfig.proxy.enabled ? '#2dd4bf' : '#fbbf24'
                }}
              />
              <strong className="mono">{proxyLabel}</strong>
              <span style={{ opacity: 0.45 }}>·</span>
              <span className="mono">{email}</span>
              {proxyConfig.unrestricted_sandbox && (
                <span style={{ padding: '1px 6px', borderRadius: 4, background: 'rgba(45,212,191,0.16)', color: '#5eead4', fontSize: 10.5 }}>
                  无限制
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </SectionBlock>
  );
}
