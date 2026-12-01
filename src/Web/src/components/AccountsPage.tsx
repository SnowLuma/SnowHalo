import { useState } from 'react';
import type { AccountSummary, State } from '../model';
import { ExportAccountModal, ImportAccountModal, RenameAccountModal } from './accounts/AccountModals';
import { AccountRow } from './accounts/AccountRow';
import { ActionButton } from './common/ActionButton';
import { PageHero } from './common/PageHero';
import { SectionBlock } from './common/SectionBlock';
import { StatusPill } from './common/StatusPill';

interface Props {
  state: State;
  busy: string | null;
  onCapture(label?: string): Promise<void>;
  onImport(json: string, label?: string): Promise<void>;
  onExport(id: string): Promise<string | undefined>;
  onRename(id: string, label: string): Promise<void>;
  onDelete(id: string): Promise<void>;
  onSwitch(id: string, restart: boolean): Promise<void>;
  onProbeQuota(id: string): Promise<void>;
}

export function AccountsPage({
  state,
  busy,
  onCapture,
  onImport,
  onExport,
  onRename,
  onDelete,
  onSwitch,
  onProbeQuota
}: Props) {
  const { liveAccount, accounts } = state;
  const [restartOnSwitch, setRestartOnSwitch] = useState(true);
  const [importOpen, setImportOpen] = useState(false);
  const [exportModal, setExportModal] = useState<{ email: string; json: string } | null>(null);
  const [renameTarget, setRenameTarget] = useState<AccountSummary | null>(null);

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
            <ActionButton disabled={!!busy} onClick={() => setImportOpen(true)}>导入</ActionButton>
            <ActionButton
              variant="solid"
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
            <span className="card-sub">暂无账号，请先登录 Antigravity 后捕获或导入 JSON。</span>
          </div>
        ) : (
          <div className="data-list">
            {accounts.map((acc) => (
              <AccountRow
                key={acc.id}
                account={acc}
                busy={busy}
                restartOnSwitch={restartOnSwitch}
                onSwitch={(id, restart) => void onSwitch(id, restart)}
                onProbeQuota={(id) => void onProbeQuota(id)}
                onExport={async (id) => {
                  const json = await onExport(id);
                  if (json) setExportModal({ email: acc.email, json });
                }}
                onRename={setRenameTarget}
                onDelete={(id) => void onDelete(id)}
              />
            ))}
          </div>
        )}
      </SectionBlock>

      {importOpen && (
        <ImportAccountModal
          busy={busy}
          onClose={() => setImportOpen(false)}
          onSubmit={onImport}
        />
      )}

      {exportModal && (
        <ExportAccountModal
          email={exportModal.email}
          json={exportModal.json}
          onClose={() => setExportModal(null)}
        />
      )}

      {renameTarget && (
        <RenameAccountModal
          initialLabel={renameTarget.label}
          busy={busy}
          onClose={() => setRenameTarget(null)}
          onSubmit={(label) => onRename(renameTarget.id, label)}
        />
      )}
    </div>
  );
}
