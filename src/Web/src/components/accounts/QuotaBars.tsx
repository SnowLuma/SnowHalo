import type { AccountQuotaSnapshot, ModelQuotaInfo, QuotaPoolInfo } from '../../model';

interface Props {
  quota: AccountQuotaSnapshot;
}

function formatResetTime(iso: string | null): { text: string; title: string } | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;

  const fullTitle = date.toLocaleString('zh-CN', { hour12: false });
  const diffMs = date.getTime() - Date.now();
  if (diffMs <= 0) return { text: '待刷新重置', title: fullTitle };

  const totalMins = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMins / 1440);
  const hours = Math.floor((totalMins % 1440) / 60);
  const mins = totalMins % 60;

  if (days > 0) return { text: `${days}天${hours}小时后`, title: fullTitle };
  if (hours > 0) return { text: `${hours}小时${mins}分后`, title: fullTitle };
  return { text: `${Math.max(1, mins)}分钟后`, title: fullTitle };
}

function classifyFamily(m: ModelQuotaInfo): 'gemini' | 'claude' | 'other' {
  const s = `${m.displayName} ${m.modelId}`.toLowerCase();
  if (s.includes('gemini')) return 'gemini';
  if (s.includes('claude') || s.includes('gpt')) return 'claude';
  return 'other';
}

function fallbackPools(models: ModelQuotaInfo[]): QuotaPoolInfo[] {
  const groups = new Map<string, QuotaPoolInfo>();
  for (const m of models) {
    const fam = classifyFamily(m);
    const key = `${fam}|${m.remainingPercent}|${m.resetTime ?? ''}`;
    const existing = groups.get(key);
    if (existing) {
      if (!existing.modelNames.includes(m.displayName)) {
        existing.modelNames.push(m.displayName);
        existing.modelsSummary = existing.modelNames.join(' · ');
      }
      continue;
    }
    const title = fam === 'gemini' ? 'Gemini' : fam === 'claude' ? 'Claude / GPT' : m.displayName;
    groups.set(key, {
      poolId: key,
      displayName: title,
      modelsSummary: m.displayName,
      modelNames: [m.displayName],
      buckets: [
        {
          bucketId: m.modelId,
          window: '',
          label: '共享配额',
          remainingPercent: m.remainingPercent,
          resetTime: m.resetTime
        }
      ]
    });
  }
  return Array.from(groups.values());
}

export function QuotaBars({ quota }: Props) {
  const pools = quota.pools && quota.pools.length > 0 ? quota.pools : fallbackPools(quota.models);
  if (pools.length === 0) return null;

  return (
    <div className="quota-pools">
      {pools.map((pool) => {
        const cleanTitle = pool.displayName.replace(/\s*模型池$/, '');
        const modelsTip = pool.modelNames.length > 0 ? pool.modelNames.join('\n') : pool.modelsSummary;

        if (pool.buckets.length === 1) {
          const b = pool.buckets[0];
          const reset = formatResetTime(b.resetTime);
          const pct = Math.max(0, Math.min(100, b.remainingPercent));
          const label = b.label && b.label !== '共享配额' ? `${cleanTitle} · ${b.label}` : cleanTitle;
          return (
            <div className="quota-pool" key={pool.poolId}>
              <div className="quota-label">
                <span className="quota-pool-title" title={modelsTip || label}>{label}</span>
                <span className="quota-label-right">
                  {reset && (
                    <span className="quota-reset" title={`重置时间：${reset.title}`}>
                      {reset.text}重置
                    </span>
                  )}
                  <strong className="mono">{pct}%</strong>
                </span>
              </div>
              <div className="quota-track">
                <div
                  className={`quota-fill ${pct <= 15 ? 'is-low' : ''}`}
                  style={{ width: pct === 0 ? '0%' : `${Math.max(2, pct)}%` }}
                />
              </div>
            </div>
          );
        }

        return (
          <div className="quota-pool" key={pool.poolId}>
            <div className="quota-pool-head">
              <span className="quota-pool-title" title={modelsTip}>{cleanTitle}</span>
            </div>
            <div className="quota-grid">
              {pool.buckets.map((b) => {
                const reset = formatResetTime(b.resetTime);
                const pct = Math.max(0, Math.min(100, b.remainingPercent));
                return (
                  <div className="quota-item" key={b.bucketId}>
                    <div className="quota-label">
                      <span title={b.label}>{b.label}</span>
                      <span className="quota-label-right">
                        {reset && (
                          <span className="quota-reset" title={`重置时间：${reset.title}`}>
                            {reset.text}
                          </span>
                        )}
                        <strong className="mono">{pct}%</strong>
                      </span>
                    </div>
                    <div className="quota-track">
                      <div
                        className={`quota-fill ${pct <= 15 ? 'is-low' : ''}`}
                        style={{ width: pct === 0 ? '0%' : `${Math.max(2, pct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
