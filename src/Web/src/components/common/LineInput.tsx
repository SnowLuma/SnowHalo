import type { InputHTMLAttributes } from 'react';
import { cx } from '../../model';

interface Props extends InputHTMLAttributes<HTMLInputElement> {
  mono?: boolean;
}

export function LineInput({ mono, className, ...rest }: Props) {
  return <input className={cx('line-input', mono && 'is-mono', className)} {...rest} />;
}
