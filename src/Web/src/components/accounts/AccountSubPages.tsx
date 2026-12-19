import { useEffect, useRef, useState } from 'react';
import { ActionButton } from '../common/ActionButton';
import { LineInput } from '../common/LineInput';
import { SectionBlock } from '../common/SectionBlock';
import { SettingRow } from '../common/SettingRow';
import { SubPage } from '../common/SubPage';

export function ImportAccountSubPage({
  busy,
  onBack,
  onSubmit
}: {
  busy: string | null;
  onBack(): void;
  onSubmit(json: string, label?: string): Promise<void>;
}) {
  const [json, setJson] = useState('');
  const [label, setLabel] = useState('');

  const handleSubmit = async () => {
    await onSubmit(json, label || undefined);
    onBack();
  };

  return (
    <SubPage
      title="导入账号凭据"
      backLabel="返回账号"
      onBack={onBack}
      actions={
        <ActionButton
          variant="primary"
          disabled={!!busy || !json.trim()}
          loading={busy === 'import-account'}
          onClick={() => void handleSubmit()}
        >
          确认导入
        </ActionButton>
      }
    >
      <SectionBlock title="凭据信息" description="保存在本地 accounts.json">
        <SettingRow label="备注名称" hint="可选">
          <LineInput value={label} onChange={(e) => setLabel(e.currentTarget.value)} placeholder="主力账号" />
        </SettingRow>
        <div className="field-row" style={{ alignItems: 'start' }}>
          <span className="field-label" style={{ paddingTop: 6 }}>凭据 JSON</span>
          <textarea
            rows={10}
            className="mono"
            value={json}
            onChange={(e) => setJson(e.currentTarget.value)}
            placeholder='{"id_token_email":"...","token":{"refresh_token":"..."}}'
          />
        </div>
      </SectionBlock>
    </SubPage>
  );
}

export function ExportAccountSubPage({
  email,
  json,
  onBack
}: {
  email: string;
  json: string;
  onBack(): void;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
  }, []);

  return (
    <SubPage
      title={`导出 · ${email}`}
      backLabel="返回账号"
      onBack={onBack}
      actions={
        <ActionButton
          variant="primary"
          onClick={() => {
            void navigator.clipboard.writeText(json);
            setCopied(true);
            if (timerRef.current !== null) clearTimeout(timerRef.current);
            timerRef.current = window.setTimeout(() => {
              timerRef.current = null;
              setCopied(false);
            }, 1800);
          }}
        >
          {copied ? '已复制' : '复制 JSON'}
        </ActionButton>
      }
    >
      <SectionBlock title="明文凭据">
        <textarea rows={14} readOnly className="mono" value={json} />
      </SectionBlock>
    </SubPage>
  );
}

export function RenameAccountSubPage({
  email,
  initialLabel,
  busy,
  onBack,
  onSubmit
}: {
  email: string;
  initialLabel: string;
  busy: string | null;
  onBack(): void;
  onSubmit(label: string): Promise<void>;
}) {
  const [label, setLabel] = useState(initialLabel);

  const handleSave = async () => {
    await onSubmit(label);
    onBack();
  };

  return (
    <SubPage
      title="修改账号备注"
      backLabel="返回账号"
      onBack={onBack}
      actions={
        <ActionButton
          variant="primary"
          disabled={!!busy || !label.trim()}
          loading={busy === 'rename-account'}
          onClick={() => void handleSave()}
        >
          保存
        </ActionButton>
      }
    >
      <SectionBlock title="账号信息">
        <SettingRow label="邮箱">
          <span className="mono muted-note">{email}</span>
        </SettingRow>
        <SettingRow label="显示备注">
          <LineInput
            autoFocus
            value={label}
            onChange={(e) => setLabel(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && label.trim()) {
                e.preventDefault();
                void handleSave();
              }
            }}
          />
        </SettingRow>
      </SectionBlock>
    </SubPage>
  );
}
