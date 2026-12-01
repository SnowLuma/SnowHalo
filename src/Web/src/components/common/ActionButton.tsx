import type { ButtonHTMLAttributes } from 'react';
import { cx } from '../../model';

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'solid' | 'danger';
  size?: 'normal' | 'small';
  loading?: boolean;
}

export function ActionButton({
  variant = 'default',
  size = 'normal',
  loading = false,
  className,
  children,
  disabled,
  ...rest
}: Props) {
  return (
    <button
      type="button"
      className={cx(
        'button',
        variant !== 'default' && variant,
        size === 'small' && 'small',
        loading && 'is-busy',
        className
      )}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading && <span className="spinner" aria-hidden="true" />}
      <span className="button-label">{children}</span>
    </button>
  );
}
