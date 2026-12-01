import type { AccountSummary, State } from '../model';
import { AccountRow } from './accounts/AccountRow';
import { ActionButton } from './common/ActionButton';
import { PageHero } from './common/PageHero';

interface Props {
  state: State;
  busy: string | null;
  onOAuthLogin(): Promise<void>;
  onCancelOAuth(): void;
  onOpenImport(): void;
  onOpenExport(account: AccountSummary): void;
  onOpenRename(account: AccountSummary): void;
  onDelete(id: string): Promise<void>;
  onSwitch(id: string): Promise<void>;
  onProbeQuota(id: string): Promise<void>;
}

export function AccountsPage({
  state,
  busy,
  onOAuthLogin,
  onCancelOAuth,
  onOpenImport,
  onOpenExport,
  onOpenRename,
  onDelete,
  onSwitch,
  onProbeQuota
}: Props) {
  const { accounts } = state;
  const oauthBusy = busy === 'oauth-login';

  return (
    <div className="page-wrap">
      <PageHero
        title="账号"
        actions={
          <>
            {oauthBusy ? (
              <ActionButton variant="danger" onClick={onCancelOAuth}>取消 OAuth</ActionButton>
            ) : (
              <ActionButton variant="primary" disabled={!!busy} onClick={() => void onOAuthLogin()}>
                OAuth 登录
              </ActionButton>
            )}
            <ActionButton disabled={!!busy} onClick={onOpenImport}>导入</ActionButton>
          </>
        }
      />

      <div className="accounts-list-head">
        <span>已保存账号 ({accounts.length})</span>
      </div>

      {accounts.length === 0 ? (
        <div className="field-row">
          <span className="muted-note">暂无账号，可使用 OAuth 登录或导入凭据 JSON。</span>
        </div>
      ) : (
        <div className={accounts.length > 1 ? 'data-list account-grid' : 'data-list'}>
          {accounts.map((acc) => (
            <AccountRow
              key={acc.id}
              account={acc}
              busy={busy}
              onSwitch={(id) => void onSwitch(id)}
              onProbeQuota={(id) => void onProbeQuota(id)}
              onExport={() => onOpenExport(acc)}
              onRename={onOpenRename}
              onDelete={(id) => void onDelete(id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
