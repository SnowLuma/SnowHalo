import type { ReactNode } from 'react';

interface SubPageProps {
  title: string;
  backLabel: string;
  actions?: ReactNode;
  children: ReactNode;
  onBack(): void;
}

export function SubPage({ title, backLabel, actions, children, onBack }: SubPageProps) {
  return (
    <article className="subpage" data-page>
      <header className="subpage-header">
        <div className="subpage-header-inner">
          <button type="button" className="back-link" data-back onClick={onBack}>
            <i aria-hidden="true" />
            {backLabel}
          </button>
          <div className="subpage-title">
            <h1>{title}</h1>
            {actions && <div className="hero-actions">{actions}</div>}
          </div>
        </div>
      </header>
      <div className="subpage-scroll">
        <div className="subpage-wrap">{children}</div>
      </div>
    </article>
  );
}

interface DrillRowProps {
  label: string;
  hint?: string;
  summary: string;
  mono?: boolean;
  onClick(): void;
}

export function DrillRow({ label, hint, summary, mono, onClick }: DrillRowProps) {
  return (
    <button type="button" className="drill-row" onClick={onClick}>
      <span className="drill-label">
        <span>{label}</span>
        {hint && <small>{hint}</small>}
      </span>
      <span className="drill-right">
        <span className={mono ? 'drill-summary mono' : 'drill-summary'}>{summary}</span>
        <i className="drill-chevron" aria-hidden="true" />
      </span>
    </button>
  );
}
