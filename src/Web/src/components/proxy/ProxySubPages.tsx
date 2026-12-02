import { useEffect, useState } from 'react';
import type { SnowHaloProxyConfig } from '../../model';
import { ActionButton } from '../common/ActionButton';
import { LineInput } from '../common/LineInput';
import { SectionBlock } from '../common/SectionBlock';
import { SettingRow } from '../common/SettingRow';
import { SubPage } from '../common/SubPage';
import { SwitchRow } from '../common/SwitchRow';

export type ProxySubKind = 'proxy-server' | 'proxy-routing';

interface Props {
  kind: ProxySubKind;
  config: SnowHaloProxyConfig;
  busy: string | null;
  onBack(): void;
  onSave(next: SnowHaloProxyConfig): Promise<void>;
  onDetectSystemProxy(): Promise<{ type: 'socks5' | 'http'; host: string; port: number } | undefined>;
}

export function ProxyConfigSubPage({ kind, config, busy, onBack, onSave, onDetectSystemProxy }: Props) {
  const [draft, setDraft] = useState<SnowHaloProxyConfig>(config);

  useEffect(() => {
    setDraft(config);
  }, [config]);

  const titleMap: Record<ProxySubKind, string> = {
    'proxy-server': '代理服务器设置',
    'proxy-routing': '绕过与超时'
  };

  const commit = async () => {
    await onSave(draft);
  };

  return (
    <SubPage
      title={titleMap[kind]}
      backLabel="返回网络"
      onBack={onBack}
      actions={
        <>
          {kind === 'proxy-server' && (
            <ActionButton
              disabled={!!busy}
              onClick={async () => {
                const sys = await onDetectSystemProxy();
                if (sys) setDraft({ ...draft, proxy: { ...draft.proxy, enabled: true, ...sys } });
              }}
            >
              读取系统代理
            </ActionButton>
          )}
          <ActionButton
            variant="primary"
            disabled={!!busy}
            loading={busy === 'save-proxy-config'}
            onClick={() => void commit()}
          >
            保存设置
          </ActionButton>
        </>
      }
    >
      {kind === 'proxy-server' && (
        <SectionBlock title="代理服务器">
          <SwitchRow
            label="启用代理"
            checked={draft.proxy.enabled}
            onChange={(enabled) => setDraft({ ...draft, proxy: { ...draft.proxy, enabled } })}
          />
          <SettingRow label="协议">
            <select
              value={draft.proxy.type}
              onChange={(e) =>
                setDraft({ ...draft, proxy: { ...draft.proxy, type: e.currentTarget.value as 'socks5' | 'http' } })
              }
            >
              <option value="socks5">SOCKS5</option>
              <option value="http">HTTP</option>
            </select>
          </SettingRow>
          <SettingRow label="地址与端口">
            <div className="field-host-port">
              <LineInput
                mono
                value={draft.proxy.host}
                onChange={(e) => setDraft({ ...draft, proxy: { ...draft.proxy, host: e.currentTarget.value } })}
                placeholder="127.0.0.1"
              />
              <LineInput
                mono
                type="number"
                min={1}
                max={65535}
                value={draft.proxy.port || ''}
                placeholder="端口"
                onChange={(e) =>
                  setDraft({ ...draft, proxy: { ...draft.proxy, port: Number(e.currentTarget.value) || 0 } })
                }
              />
            </div>
          </SettingRow>
        </SectionBlock>
      )}

      {kind === 'proxy-routing' && (
        <SectionBlock title="绕过与超时">
          <SwitchRow
            label="绕过内网与回环"
            checked={draft.proxy_rules.routing.use_default_private}
            onChange={(checked) =>
              setDraft({
                ...draft,
                proxy_rules: {
                  ...draft.proxy_rules,
                  routing: { ...draft.proxy_rules.routing, use_default_private: checked }
                }
              })
            }
          />
          <SettingRow label="连接超时 (ms)">
            <LineInput
              mono
              type="number"
              min={500}
              max={120000}
              value={draft.timeout.connect}
              onChange={(e) =>
                setDraft({ ...draft, timeout: { ...draft.timeout, connect: Number(e.currentTarget.value) || 10000 } })
              }
            />
          </SettingRow>
          <SettingRow label="发送超时 (ms)">
            <LineInput
              mono
              type="number"
              min={500}
              max={120000}
              value={draft.timeout.send}
              onChange={(e) =>
                setDraft({ ...draft, timeout: { ...draft.timeout, send: Number(e.currentTarget.value) || 30000 } })
              }
            />
          </SettingRow>
          <SettingRow label="接收超时 (ms)">
            <LineInput
              mono
              type="number"
              min={500}
              max={120000}
              value={draft.timeout.recv}
              onChange={(e) =>
                setDraft({ ...draft, timeout: { ...draft.timeout, recv: Number(e.currentTarget.value) || 30000 } })
              }
            />
          </SettingRow>
        </SectionBlock>
      )}
    </SubPage>
  );
}
