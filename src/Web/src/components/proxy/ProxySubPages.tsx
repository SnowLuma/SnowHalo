import { useEffect, useState } from 'react';
import type { SnowHaloProxyConfig } from '../../model';
import { ActionButton } from '../common/ActionButton';
import { LineInput } from '../common/LineInput';
import { SectionBlock } from '../common/SectionBlock';
import { SettingRow } from '../common/SettingRow';
import { SubPage } from '../common/SubPage';
import { SwitchRow } from '../common/SwitchRow';

export type ProxySubKind = 'proxy-server' | 'proxy-routing' | 'proxy-injection';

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
  const [portsText, setPortsText] = useState(config.proxy_rules.allowed_ports.join(', '));
  const [targetsText, setTargetsText] = useState(config.target_processes.join(', '));

  useEffect(() => {
    setDraft(config);
    setPortsText(config.proxy_rules.allowed_ports.join(', '));
    setTargetsText(config.target_processes.join(', '));
  }, [config]);

  const titleMap: Record<ProxySubKind, string> = {
    'proxy-server': '代理服务器设置',
    'proxy-routing': '路由、DNS 与 Fake-IP',
    'proxy-injection': '子进程注入与日志级别'
  };

  const commit = async () => {
    const allowed_ports = portsText
      .split(/[\s,]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0 && n <= 65535);
    const target_processes = targetsText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    await onSave({
      ...draft,
      target_processes,
      proxy_rules: { ...draft.proxy_rules, allowed_ports }
    });
  };

  return (
    <SubPage
      title={titleMap[kind]}
      backLabel="返回代理"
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
            保存并热更新
          </ActionButton>
        </>
      }
    >
      {kind === 'proxy-server' && (
        <SectionBlock title="上游节点">
          <SwitchRow
            label="启用透明代理"
            checked={draft.proxy.enabled}
            onChange={(enabled) => setDraft({ ...draft, proxy: { ...draft.proxy, enabled } })}
          />
          <SettingRow label="代理协议">
            <select
              value={draft.proxy.type}
              onChange={(e) =>
                setDraft({ ...draft, proxy: { ...draft.proxy, type: e.currentTarget.value as 'socks5' | 'http' } })
              }
            >
              <option value="socks5">SOCKS5</option>
              <option value="http">HTTP CONNECT</option>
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
                value={draft.proxy.port}
                onChange={(e) =>
                  setDraft({ ...draft, proxy: { ...draft.proxy, port: Number(e.currentTarget.value) || 7890 } })
                }
              />
            </div>
          </SettingRow>
          <SettingRow label="认证信息">
            <div className="field-pair">
              <LineInput
                value={draft.proxy.username}
                onChange={(e) => setDraft({ ...draft, proxy: { ...draft.proxy, username: e.currentTarget.value } })}
                placeholder="用户名（可选）"
              />
              <LineInput
                type="password"
                value={draft.proxy.password}
                onChange={(e) => setDraft({ ...draft, proxy: { ...draft.proxy, password: e.currentTarget.value } })}
                placeholder="密码（可选）"
              />
            </div>
          </SettingRow>
        </SectionBlock>
      )}

      {kind === 'proxy-routing' && (
        <SectionBlock title="分流与解析规则">
          <SettingRow label="DNS 模式">
            <select
              value={draft.proxy_rules.dns_mode}
              onChange={(e) =>
                setDraft({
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
              onChange={(e) => setDraft({ ...draft, fake_ip: { ...draft.fake_ip, cidr: e.currentTarget.value } })}
            />
          </SettingRow>
          <SettingRow label="IPv6 策略">
            <select
              value={draft.proxy_rules.ipv6_mode}
              onChange={(e) =>
                setDraft({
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
          <SettingRow label="允许端口" hint="留空表示全部">
            <LineInput mono value={portsText} onChange={(e) => setPortsText(e.currentTarget.value)} placeholder="80, 443" />
          </SettingRow>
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
        </SectionBlock>
      )}

      {kind === 'proxy-injection' && (
        <SectionBlock title="子进程与日志">
          <SwitchRow
            label="子进程注入"
            checked={draft.child_injection}
            onChange={(child_injection) => setDraft({ ...draft, child_injection })}
          />
          <SettingRow label="注入模式">
            <select
              value={draft.child_injection_mode}
              onChange={(e) =>
                setDraft({ ...draft, child_injection_mode: e.currentTarget.value as 'filtered' | 'all' })
              }
            >
              <option value="filtered">过滤目标进程</option>
              <option value="all">全部子进程</option>
            </select>
          </SettingRow>
          <SettingRow label="目标进程" hint="逗号分隔">
            <LineInput mono value={targetsText} onChange={(e) => setTargetsText(e.currentTarget.value)} />
          </SettingRow>
          <SettingRow label="日志级别">
            <select value={draft.log_level} onChange={(e) => setDraft({ ...draft, log_level: e.currentTarget.value })}>
              <option value="info">Info</option>
              <option value="debug">Debug</option>
              <option value="warn">Warn</option>
              <option value="error">Error</option>
              <option value="off">关闭</option>
            </select>
          </SettingRow>
          <SwitchRow
            label="流量明细日志"
            checked={draft.traffic_logging}
            onChange={(traffic_logging) => setDraft({ ...draft, traffic_logging })}
          />
        </SectionBlock>
      )}
    </SubPage>
  );
}
