import type { ReactNode } from 'react';

interface Props {
  title: string;
  meta?: ReactNode;
  actions?: ReactNode;
}

export function PageHero({ title, meta, actions }: Props) {
  return (
    <header className="page-hero">
      <div className="hero-id">
        <h1>{title}</h1>
        {meta && <div className="hero-meta">{meta}</div>}
      </div>
      {actions && <div className="hero-actions">{actions}</div>}
    </header>
  );
}
