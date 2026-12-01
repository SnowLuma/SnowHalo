import { useState } from 'react';
import type { AccountSummary, State } from '../model';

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
  const [importJson, setImportJson] = useState('');
  const [importLabel, setImportLabel] = useState('');
  const [exportModal, setExportModal] = useState<{ email: string; json: string } | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ id: string; label: string } | null>(null);

  return (
    <div className="page-wrap">
      <section className="hero-banner">
        <div className="hero-title">
          <h1>账号管理</h1>
          <div className="hero-meta">
            <span className={`status-pill ${liveAccount.signedIn ? 'is-live' : 'is-warn'}`}>
              <span className="status-dot" />
              {liveAccount.signedIn ? `本机当前：${liveAccount.email ?? '已登录'}` : '本机未检测到登录凭据'}
            </span>
            {liveAccount.installationId && (
              <span className="mono" title={liveAccount.installationId}>
                设备标识：{liveAccount.installationId.slice(0, 8)}…
              </span>
            )}
          </div>
        </div>
        <div className="hero-actions">
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--muted)' }}>
            <input
              type="checkbox"
              checked={restartOnSwitch}
              onChange={(e) => setRestartOnSwitch(e.currentTarget.checked)}
            />
            切换后自动重启 Antigravity
          </label>
          <button className="button outline" disabled={!!busy} onClick={() => setImportOpen(true)}>
            导入 JSON
          </button>
          <button className="button primary" disabled={!!busy || !liveAccount.signedIn} onClick={() => void onCapture()}>
            {busy === 'capture-account' && <span className="spinner" />}
            捕获当前登录账号
          </button>
        </div>
      </section>

      {accounts.length === 0 ? (
        <section className="glass-card">
          <h3>账号库为空</h3>
          <p className="card-sub">
            先在 Antigravity 客户端中登录 Google 账号，然后点击右上角「捕获当前登录账号」即可加密保存至本地 DPAPI 凭据库，实现多账号一键无缝切换与配额监测。
          </p>
        </section>
      ) : (
        <div className="card-grid">
          {accounts.map((acc: AccountSummary) => (
            <section className="glass-card" key={acc.id}>
              <div className="card-head">
                <div style={{ minWidth: 0 }}>
                  <h3 style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{acc.label}</h3>
                  <div className="path" title={acc.email}>{acc.email}</div>
                </div>
                {acc.isCurrent ? (
                  <span className="status-pill is-live">当前使用</span>
                ) : (
                  <span className="status-pill">{acc.quota?.tier ?? acc.authMethod}</span>
                )}
              </div>

              {acc.quota && (
                <div style={{ display: 'grid', gap: 8 }}>
                  <div className="hero-meta" style={{ fontSize: 12 }}>
                    <span>等级：<strong>{acc.quota.tier}</strong></span>
                    <span>状态：{acc.quota.statusText}</span>
                  </div>
                  {acc.quota.models.length > 0 && (
                    <div className="quota-bars">
                      {acc.quota.models.slice(0, 5).map((m) => (
                        <div className="quota-item" key={m.modelId}>
                          <div className="quota-label">
                            <span>{m.displayName}</span>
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
                  )}
                </div>
              )}

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                {!acc.isCurrent && (
                  <button
                    className="button primary small"
                    disabled={!!busy}
                    onClick={() => void onSwitch(acc.id, restartOnSwitch)}
                  >
                    切换为此账号
                  </button>
                )}
                <button className="button outline small" disabled={!!busy} onClick={() => void onProbeQuota(acc.id)}>
                  {busy === `quota-${acc.id}` ? '查询中…' : '刷新配额'}
                </button>
                <button
                  className="button small"
                  disabled={!!busy}
                  onClick={async () => {
                    const json = await onExport(acc.id);
                    if (json) setExportModal({ email: acc.email, json });
                  }}
                >
                  导出
                </button>
                <button
                  className="button small"
                  disabled={!!busy}
                  onClick={() => setRenameTarget({ id: acc.id, label: acc.label })}
                >
                  备注
                </button>
                <button className="button danger small" disabled={!!busy} onClick={() => void onDelete(acc.id)}>
                  删除
                </button>
              </div>
            </section>
          ))}
        </div>
      )}

      {importOpen && (
        <div className="modal-backdrop" role="presentation">
          <form
            className="modal-dialog"
            onSubmit={async (e) => {
              e.preventDefault();
              await onImport(importJson, importLabel || undefined);
              setImportJson('');
              setImportLabel('');
              setImportOpen(false);
            }}
          >
            <h2>导入账号凭证 JSON</h2>
            <p>支持 Antigravity 凭据格式（包含 token / refresh_token 与邮箱字段）。</p>
            <label>
              备注名称（可选）
              <input value={importLabel} onChange={(e) => setImportLabel(e.currentTarget.value)} placeholder="例如：主力 Pro 账号" />
            </label>
            <label>
              JSON 内容
              <textarea
                rows={6}
                required
                className="mono"
                value={importJson}
                onChange={(e) => setImportJson(e.currentTarget.value)}
                placeholder='{"id_token_email":"user@gmail.com","token":{"access_token":"...","refresh_token":"..."}}'
              />
            </label>
            <div className="modal-actions">
              <button type="button" className="button" onClick={() => setImportOpen(false)}>取消</button>
              <button type="submit" className="button primary" disabled={!!busy}>导入保存</button>
            </div>
          </form>
        </div>
      )}

      {exportModal && (
        <div className="modal-backdrop" role="presentation">
          <div className="modal-dialog">
            <h2>导出凭据 · {exportModal.email}</h2>
            <textarea rows={8} readOnly className="mono" value={exportModal.json} />
            <div className="modal-actions">
              <button
                type="button"
                className="button outline"
                onClick={() => void navigator.clipboard.writeText(exportModal.json)}
              >
                复制 JSON
              </button>
              <button type="button" className="button primary" onClick={() => setExportModal(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {renameTarget && (
        <div className="modal-backdrop" role="presentation">
          <form
            className="modal-dialog"
            onSubmit={async (e) => {
              e.preventDefault();
              await onRename(renameTarget.id, renameTarget.label);
              setRenameTarget(null);
            }}
          >
            <h2>修改账号备注</h2>
            <label>
              备注名称
              <input
                autoFocus
                required
                value={renameTarget.label}
                onChange={(e) => setRenameTarget({ ...renameTarget, label: e.currentTarget.value })}
              />
            </label>
            <div className="modal-actions">
              <button type="button" className="button" onClick={() => setRenameTarget(null)}>取消</button>
              <button type="submit" className="button primary" disabled={!!busy}>保存</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
