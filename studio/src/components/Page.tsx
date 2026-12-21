import { Fragment } from 'react';
import { Link } from 'react-router';

// The parts every screen of Studio is made of, so that each one reads the
// same way: a header with where the screen sits, its title and its actions; a
// toolbar of filters; and, for a list, a table with the selected row beside it.

export type Crumb = { to: string; label: string };

// Crumbs lead back to the screens a screen sits in, the nearest last.
export function Crumbs({ crumbs }: { crumbs: Crumb[] }) {
  if (crumbs.length === 0) return null;
  return (
    <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-sm text-base-content/70">
      {crumbs.map((c) => (
        <Fragment key={c.to}>
          <Link className="link link-hover" to={c.to}>
            {c.label}
          </Link>
          <span aria-hidden>/</span>
        </Fragment>
      ))}
    </nav>
  );
}

// PageHeader names the screen. Crumbs lead back to the screens it sits in,
// the actions go on the right, and the description says in a line what the
// screen shows.
export function PageHeader({
  title,
  crumbs = [],
  badges,
  actions,
  description,
}: {
  title: React.ReactNode;
  crumbs?: Crumb[];
  badges?: React.ReactNode;
  actions?: React.ReactNode;
  description?: React.ReactNode;
}) {
  return (
    <header className="flex flex-col gap-1">
      <Crumbs crumbs={crumbs} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="min-w-0 text-lg font-semibold break-words">{title}</h1>
        {badges}
        {actions ? <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {description ? <div className="text-sm text-base-content/70">{description}</div> : null}
    </header>
  );
}

// Toolbar holds the filters of a screen in one row that wraps, with the
// count of what they let through at the end.
export function Toolbar({ label = 'Filters', count, children }: { label?: string; count?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div role="toolbar" aria-label={label} className="flex flex-wrap items-center gap-2">
      {children}
      {count !== undefined ? <span className="text-sm text-base-content/60">{count}</span> : null}
    </div>
  );
}

// ListWithDetails puts a list and the details of its selected row side by
// side when the sheet is wide enough, and one over the other when it is not.
// Until a row is selected the list has the whole width, with a line under it
// that says what selecting gives. An empty list has nothing to select.
export function ListWithDetails({ list, details, hint, empty = false }: { list: React.ReactNode; details: React.ReactNode; hint: string; empty?: boolean }) {
  const open = details !== null && details !== undefined && details !== false;
  // The list keeps its place in the tree, so selecting a row does not draw it again.
  return (
    <div className={`grid items-start gap-3 ${open ? '@4xl:grid-cols-[minmax(0,1fr)_minmax(16rem,22rem)]' : ''}`}>
      <div className="min-w-0">{list}</div>
      {empty ? null : open ? (
        <aside aria-label="Details" className="flex min-w-0 flex-col gap-3 rounded-box border border-base-300 p-3 @4xl:sticky @4xl:top-0">
          {details}
        </aside>
      ) : (
        <p className="-mt-1 text-xs text-base-content/60">{hint}</p>
      )}
    </div>
  );
}

// Page is the frame of a screen: its parts one under the other, at the
// spacing every screen uses.
export function Page({ children, label }: { children: React.ReactNode; label?: string }) {
  return (
    <section aria-label={label} className="@container flex flex-col gap-3">
      {children}
    </section>
  );
}
