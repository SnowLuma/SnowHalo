import type { GoogleAvailabilityResult, ProxyProbeResult } from '../../model';
import { ActionButton } from '../common/ActionButton';
import { SectionBlock } from '../common/SectionBlock';
import { StatusPill } from '../common/StatusPill';

interface Props {
  busy: string | null;
  proxyProbe: ProxyProbeResult | null;
  diag: GoogleAvailabilityResult | null;
  onProbeProxy(): void;
  onProbeGoogle(): void;
}

export function ProxyDiagnosticsPanel({ busy, proxyProbe, diag, onProbeProxy, onProbeGoogle }: Props) {
  return (
    <SectionBlock title="连接检测">
      <div className="field-row">
        <span className="field-label">可用性</span>
        <div className="field-control" style={{ justifyContent: 'flex-start' }}>
          <ActionButton size="small" disabled={!!busy} loading={busy === 'probe-proxy'} onClick={onProbeProxy}>
            本地代理
          </ActionButton>
          <ActionButton variant="primary" size="small" disabled={!!busy} loading={busy === 'probe-google'} onClick={onProbeGoogle}>
            Google 服务
          </ActionButton>
          {proxyProbe && <StatusPill tone={proxyProbe.ok ? 'live' : 'bad'} label={proxyProbe.message} />}
        </div>
      </div>

      {diag && (
        <div className="diag-grid">
          <div className="diag-item">
            <div className="diag-item-head">
              <strong>出口节点（{diag.egress.via === 'proxy' ? '代理' : '直连'}）</strong>
              <StatusPill
                tone={diag.egress.ok ? (diag.egress.isDatacenter ? 'warn' : 'live') : 'bad'}
                label={diag.egress.ok ? (diag.egress.isDatacenter ? '机房 IP' : '原生 IP') : '检测失败'}
              />
            </div>
            <p className="mono">
              {diag.egress.ok
                ? `${diag.egress.ip} · ${diag.egress.country} ${diag.egress.city} · ${diag.egress.asn} ${diag.egress.orgName}`
                : diag.egress.error}
            </p>
          </div>

          <div className="diag-item">
            <div className="diag-item-head">
              <strong>Google</strong>
              <StatusPill tone={diag.network.state === 'ok' ? 'live' : 'bad'} label={diag.network.reason} />
            </div>
            <p>{diag.network.detail}</p>
          </div>

          <div className="diag-item">
            <div className="diag-item-head">
              <strong>Gemini API</strong>
              <StatusPill
                tone={diag.geminiApi.state === 'ok' ? 'live' : diag.geminiApi.state === 'blocked' ? 'bad' : 'warn'}
                label={diag.geminiApi.reason}
              />
            </div>
            <p>{diag.geminiApi.detail}</p>
          </div>

          <div className="diag-item">
            <div className="diag-item-head">
              <strong>Antigravity</strong>
              <StatusPill
                tone={diag.antigravity.state === 'ok' ? 'live' : diag.antigravity.state === 'blocked' ? 'bad' : 'warn'}
                label={diag.antigravity.reason}
              />
            </div>
            <p>{diag.antigravity.detail}</p>
          </div>
        </div>
      )}
    </SectionBlock>
  );
}
