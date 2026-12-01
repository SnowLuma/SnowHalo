import type { AccountSummary } from '../../model';
import { ActionButton } from '../common/ActionButton';
import { StatusPill } from '../common/StatusPill';
import { QuotaBars } from './QuotaBars';

interface Props {
  account: AccountSummary;
  busy: string | null;
  onSwitch(id: string): void;
  onProbeQuota(id: string): void;
  onExport(id: string): void;
  onRename(account: AccountSummary): void;
  onDelete(id: string): void;
}

export function AccountRow({
  account: acc,
  busy,
  onSwitch,
  onProbeQuota,
  onExport,
  onRename,
  onDelete
}: Props) {
  return (
    <div
      className={!acc.isCurrent ? 'data-row is-clickable' : 'data-row'}
      onDoubleClick={() => { if (!acc.isCurrent && !busy) onSwitch(acc.id); }}
    >
      <div className="data-row-head">
        <div className="data-row-main">
          <div className="data-row-title">
            <span>{acc.label}</span>
            {acc.isCurrent ? (
              <StatusPill tone="live" label="当前使用" />
            ) : (
              <StatusPill tone="idle" label={acc.quota?.tier ?? acc.authMethod} />
            )}
            {acc.quota && !acc.quota.eligible && <StatusPill tone="bad" label="受限" />}
          </div>
          <div className="path" title={acc.email}>
            {acc.email}
            {acc.quota ? ` · ${acc.quota.tier} · ${acc.quota.statusText}` : ''}
          </div>
        </div>

        <div className="data-row-actions">
          {!acc.isCurrent && (
            <ActionButton
              variant="primary"
              size="small"
              disabled={!!busy}
              loading={busy === 'switch-account'}
              onClick={() => onSwitch(acc.id)}
            >
              切换
            </ActionButton>
          )}
          <ActionButton
            size="small"
            disabled={!!busy}
            loading={busy === `quota-${acc.id}`}
            onClick={() => onProbeQuota(acc.id)}
          >
            配额
          </ActionButton>
          <ActionButton size="small" disabled={!!busy} onClick={() => onExport(acc.id)}>
            导出
          </ActionButton>
          <ActionButton size="small" disabled={!!busy} onClick={() => onRename(acc)}>
            备注
          </ActionButton>
          <ActionButton variant="danger" size="small" disabled={!!busy} onClick={() => onDelete(acc.id)}>
            删除
          </ActionButton>
        </div>
      </div>

      {acc.quota && (acc.quota.pools?.length || acc.quota.models.length > 0) && (
        <QuotaBars quota={acc.quota} />
      )}
    </div>
  );
}
