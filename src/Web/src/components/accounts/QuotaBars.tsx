import type { ModelQuotaInfo } from '../../model';

interface Props {
  models: ModelQuotaInfo[];
}

export function QuotaBars({ models }: Props) {
  if (models.length === 0) return null;
  return (
    <div className="quota-grid">
      {models.slice(0, 6).map((m) => (
        <div className="quota-item" key={m.modelId}>
          <div className="quota-label">
            <span title={m.displayName}>{m.displayName}</span>
            <span className="mono">{m.remainingPercent}%</span>
          </div>
          <div className="quota-track">
            <div
              className={`quota-fill ${m.remainingPercent <= 15 ? 'is-low' : ''}`}
              style={{ width: `${Math.max(2, Math.min(100, m.remainingPercent))}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
