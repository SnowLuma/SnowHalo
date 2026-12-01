import type { ReactNode } from 'react';

interface Props {
  title: string;
  description?: string;
  children: ReactNode;
}

export function SectionBlock({ title, description, children }: Props) {
  return (
    <section className="editorial-section">
      <div className="section-aside">
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      <div className="section-body">
        <div className="field-list">{children}</div>
      </div>
    </section>
  );
}
