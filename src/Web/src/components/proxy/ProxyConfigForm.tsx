import type { SnowHaloProxyConfig } from '../../model';
import { LineInput } from '../common/LineInput';
import { SectionBlock } from '../common/SectionBlock';
import { SettingRow } from '../common/SettingRow';
import { SwitchRow } from '../common/SwitchRow';

interface Props {
  draft: SnowHaloProxyConfig;
  portsText: string;
  targetsText: string;
  onChangeDraft(next: SnowHaloProxyConfig): void;
  onChangePortsText(text: string): void;
  onChangeTargetsText(text: string): void;
}

export function ProxyConfigForm({
  draft,
  portsText,
  targetsText,
  onChangeDraft,
  onChangePortsText,
  onChangeTargetsText
}: Props) {
  return (
    <>
      <SectionBlock title="代理服务器">
        <SwitchRow
          label="启用代理"
          checked={draft.proxy.enabled}
          onChange={(enabled) => onChangeDraft({ ...draft, proxy: { ...draft.proxy, enabled } })}
        />
        <SettingRow label="协议">
          <select
            value={draft.proxy.type}
            onChange={(e) =>
              onChangeDraft({ ...draft, proxy: { ...draft.proxy, type: e.currentTarget.value as 'socks5' | 'http' } })
            }
          >
            <option value="socks5">SOCKS5</option>
            <option value="http">HTTP CONNECT</option>
          </select>
        </SettingRow>
        <SettingRow label="地址">
          <LineInput
            mono
            value={draft.proxy.host}
            onChange={(e) => onChangeDraft({ ...draft, proxy: { ...draft.proxy, host: e.currentTarget.value } })}
            placeholder="127.0.0.1"
          />
        </SettingRow>
        <SettingRow label="端口">
          <LineInput
            mono
            type="number"
            min={1}
            max={65535}
            value={draft.proxy.port}
            onChange={(e) =>
              onChangeDraft({ ...draft, proxy: { ...draft.proxy, port: Number(e.currentTarget.value) || 7890 } })
            }
          />
        </SettingRow>
        <SettingRow label="用户名">
          <LineInput
            value={draft.proxy.username}
            onChange={(e) => onChangeDraft({ ...draft, proxy: { ...draft.proxy, username: e.currentTarget.value } })}
            placeholder="留空则无认证"
          />
        </SettingRow>
        <SettingRow label="密码">
          <LineInput
            type="password"
            value={draft.proxy.password}
            onChange={(e) => onChangeDraft({ ...draft, proxy: { ...draft.proxy, password: e.currentTarget.value } })}
            placeholder="留空则无认证"
          />
        </SettingRow>
      </SectionBlock>

      <SectionBlock title="路由与 DNS">
        <SettingRow label="DNS 模式">
          <select
            value={draft.proxy_rules.dns_mode}
            onChange={(e) =>
              onChangeDraft({
                ...draft,
                proxy_rules: { ...draft.proxy_rules, dns_mode: e.currentTarget.value as 'fake_ip' | 'direct' }
              })
            }
          >
            <option value="fake_ip">Fake-IP（远端解析）</option>
            <option value="direct">直连 DNS</option>
          </select>
        </SettingRow>
        <SettingRow label="Fake-IP 网段">
          <LineInput
            mono
            value={draft.fake_ip.cidr}
            onChange={(e) => onChangeDraft({ ...draft, fake_ip: { ...draft.fake_ip, cidr: e.currentTarget.value } })}
          />
        </SettingRow>
        <SettingRow label="IPv6 策略">
          <select
            value={draft.proxy_rules.ipv6_mode}
            onChange={(e) =>
              onChangeDraft({
                ...draft,
                proxy_rules: { ...draft.proxy_rules, ipv6_mode: e.currentTarget.value as 'proxy' | 'direct' | 'block' }
              })
            }
          >
            <option value="proxy">代理</option>
            <option value="direct">直连</option>
            <option value="block">阻止</option>
          </select>
        </SettingRow>
        <SettingRow label="代理端口" hint="留空表示全部">
          <LineInput mono value={portsText} onChange={(e) => onChangePortsText(e.currentTarget.value)} placeholder="80, 443" />
        </SettingRow>
        <SwitchRow
          label="绕过内网与回环"
          checked={draft.proxy_rules.routing.use_default_private}
          onChange={(checked) =>
            onChangeDraft({
              ...draft,
              proxy_rules: {
                ...draft.proxy_rules,
                routing: { ...draft.proxy_rules.routing, use_default_private: checked }
              }
            })
          }
        />
      </SectionBlock>

      <SectionBlock title="注入与日志">
        <SettingRow label="子进程模式">
          <select
            value={draft.child_injection_mode}
            onChange={(e) =>
              onChangeDraft({ ...draft, child_injection_mode: e.currentTarget.value as 'filtered' | 'all' })
            }
          >
            <option value="filtered">过滤目标进程</option>
            <option value="all">全部子进程</option>
          </select>
        </SettingRow>
        <SettingRow label="目标进程">
          <LineInput mono value={targetsText} onChange={(e) => onChangeTargetsText(e.currentTarget.value)} />
        </SettingRow>
        <SettingRow label="日志级别">
          <select value={draft.log_level} onChange={(e) => onChangeDraft({ ...draft, log_level: e.currentTarget.value })}>
            <option value="info">Info</option>
            <option value="debug">Debug</option>
            <option value="warn">Warn</option>
            <option value="error">Error</option>
            <option value="off">关闭</option>
          </select>
        </SettingRow>
        <SwitchRow
          label="流量日志"
          checked={draft.traffic_logging}
          onChange={(traffic_logging) => onChangeDraft({ ...draft, traffic_logging })}
        />
      </SectionBlock>
    </>
  );
}
