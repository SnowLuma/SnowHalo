import type { ReactNode } from 'react';

interface Props {
  title: string;
  actions?: ReactNode;
}

export function PageHero({ title, actions }: Props) {
  return (
    <header className="page-hero">
      <div className="hero-id">
        <h1>{title}</h1>
      </div>
      {actions && <div className="hero-actions">{actions}</div>}
    </header>
  );
}
