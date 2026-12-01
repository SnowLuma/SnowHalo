import { useState } from 'react';
import type { AccountSummary, State } from '../model';
import { AccountRow } from './accounts/AccountRow';
import { ActionButton } from './common/ActionButton';
import { PageHero } from './common/PageHero';
import { SectionBlock } from './common/SectionBlock';
import { StatusPill } from './common/StatusPill';

interface Props {
  state: State;
  busy: string | null;
  onCapture(label?: string): Promise<void>;
  onOpenImport(): void;
  onOpenExport(account: AccountSummary): void;
  onOpenRename(account: AccountSummary): void;
  onDelete(id: string): Promise<void>;
  onSwitch(id: string, restart: boolean): Promise<void>;
  onProbeQuota(id: string): Promise<void>;
}

export function AccountsPage({
  state,
  busy,
  onCapture,
  onOpenImport,
  onOpenExport,
  onOpenRename,
  onDelete,
  onSwitch,
  onProbeQuota
}: Props) {
  const { liveAccount, accounts } = state;
  const [restartOnSwitch, setRestartOnSwitch] = useState(true);

  return (
    <div className="page-wrap">
      <PageHero
        title="账号"
        meta={
          <>
            <StatusPill
              tone={liveAccount.signedIn ? 'live' : 'warn'}
              label={liveAccount.signedIn ? (liveAccount.email ?? '已登录') : '未登录'}
            />
            {liveAccount.installationId && (
              <span className="mono" title={liveAccount.installationId}>
                ID {liveAccount.installationId.slice(0, 8)}
              </span>
            )}
          </>
        }
        actions={
          <>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, marginRight: 6 }}>
              <input
                type="checkbox"
                checked={restartOnSwitch}
                onChange={(e) => setRestartOnSwitch(e.currentTarget.checked)}
              />
              切换后重启
            </label>
            <ActionButton disabled={!!busy} onClick={onOpenImport}>导入</ActionButton>
            <ActionButton
              variant="primary"
              disabled={!!busy || !liveAccount.signedIn}
              loading={busy === 'capture-account'}
              onClick={() => void onCapture()}
            >
              捕获当前账号
            </ActionButton>
          </>
        }
      />

      <SectionBlock title={`已保存 (${accounts.length})`}>
        {accounts.length === 0 ? (
          <div className="field-row">
            <span className="field-label">列表</span>
            <span className="muted-note">暂无账号，请先登录 Antigravity 后捕获或导入 JSON。</span>
          </div>
        ) : (
          <div className={accounts.length > 1 ? 'data-list account-grid' : 'data-list'}>
            {accounts.map((acc) => (
              <AccountRow
                key={acc.id}
                account={acc}
                busy={busy}
                restartOnSwitch={restartOnSwitch}
                onSwitch={(id, restart) => void onSwitch(id, restart)}
                onProbeQuota={(id) => void onProbeQuota(id)}
                onExport={() => onOpenExport(acc)}
                onRename={onOpenRename}
                onDelete={(id) => void onDelete(id)}
              />
            ))}
          </div>
        )}
      </SectionBlock>
    </div>
  );
}
