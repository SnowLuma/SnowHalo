import { cx } from '../../model';

interface Props {
  tone?: 'idle' | 'live' | 'warn' | 'bad';
  label: string;
  dot?: boolean;
}

export function StatusPill({ tone = 'idle', label, dot = true }: Props) {
  return (
    <span className={cx('status-pill', tone !== 'idle' && `is-${tone}`)}>
      {dot && <span className="status-dot" aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}
