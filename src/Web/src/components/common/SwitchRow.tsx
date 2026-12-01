import { SettingRow } from './SettingRow';

interface Props {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange(checked: boolean): void;
}

export function SwitchRow({ label, hint, checked, disabled, onChange }: Props) {
  return (
    <SettingRow label={label} hint={hint}>
      <span />
      <input
        className="switch"
        type="checkbox"
        role="switch"
        disabled={disabled}
        checked={checked}
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
    </SettingRow>
  );
}
