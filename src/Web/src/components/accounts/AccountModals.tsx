import { useState } from 'react';
import { ActionButton } from '../common/ActionButton';
import { LineInput } from '../common/LineInput';

interface ImportModalProps {
  busy: string | null;
  onClose(): void;
  onSubmit(json: string, label?: string): Promise<void>;
}

export function ImportAccountModal({ busy, onClose, onSubmit }: ImportModalProps) {
  const [json, setJson] = useState('');
  const [label, setLabel] = useState('');

  return (
    <div className="modal-backdrop" role="presentation">
      <form
        className="modal-dialog"
        onSubmit={async (e) => {
          e.preventDefault();
          await onSubmit(json, label || undefined);
          onClose();
        }}
      >
        <h2>导入账号凭据</h2>
        <label>
          备注（可选）
          <LineInput value={label} onChange={(e) => setLabel(e.currentTarget.value)} placeholder="主力账号" />
        </label>
        <label>
          JSON 内容
          <textarea
            rows={6}
            required
            className="mono"
            value={json}
            onChange={(e) => setJson(e.currentTarget.value)}
            placeholder='{"id_token_email":"...","token":{"refresh_token":"..."}}'
          />
        </label>
        <div className="modal-actions">
          <ActionButton onClick={onClose}>取消</ActionButton>
          <ActionButton type="submit" variant="solid" loading={busy === 'import-account'}>导入</ActionButton>
        </div>
      </form>
    </div>
  );
}

export function ExportAccountModal({ email, json, onClose }: { email: string; json: string; onClose(): void }) {
  return (
    <div className="modal-backdrop" role="presentation">
      <div className="modal-dialog">
        <h2>{email}</h2>
        <textarea rows={8} readOnly className="mono" value={json} />
        <div className="modal-actions">
          <ActionButton onClick={() => void navigator.clipboard.writeText(json)}>复制</ActionButton>
          <ActionButton variant="solid" onClick={onClose}>关闭</ActionButton>
        </div>
      </div>
    </div>
  );
}

export function RenameAccountModal({
  initialLabel,
  busy,
  onClose,
  onSubmit
}: {
  initialLabel: string;
  busy: string | null;
  onClose(): void;
  onSubmit(label: string): Promise<void>;
}) {
  const [label, setLabel] = useState(initialLabel);
  return (
    <div className="modal-backdrop" role="presentation">
      <form
        className="modal-dialog"
        onSubmit={async (e) => {
          e.preventDefault();
          await onSubmit(label);
          onClose();
        }}
      >
        <h2>修改备注</h2>
        <label>
          名称
          <LineInput autoFocus required value={label} onChange={(e) => setLabel(e.currentTarget.value)} />
        </label>
        <div className="modal-actions">
          <ActionButton onClick={onClose}>取消</ActionButton>
          <ActionButton type="submit" variant="solid" loading={busy === 'rename-account'}>保存</ActionButton>
        </div>
      </form>
    </div>
  );
}
