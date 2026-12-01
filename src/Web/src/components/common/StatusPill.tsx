import { cx } from '../../model';

interface Props {
  tone?: 'live' | 'warn' | 'bad' | 'idle';
  label: string;
}

export function StatusPill({ tone = 'idle', label }: Props) {
  return <span className={cx('status-pill', `is-${tone}`)}>{label}</span>;
}
