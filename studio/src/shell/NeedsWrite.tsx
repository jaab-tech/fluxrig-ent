import { Link } from 'react-router';

// NeedsWrite stands where a screen that a read session cannot open would be:
// the runs, the audit trail and the editors. The screen asks the Mixer for
// nothing, since the Mixer refuses it to a reader, and the reader learns why
// the address did not open, from a link an operator shared for example.
export function NeedsWrite({ overlay = false }: { overlay?: boolean }) {
  const card = (
    <section role="alert" aria-labelledby="needs-write" className="card max-w-md bg-base-100 shadow-md">
      <div className="card-body gap-3">
        <h2 id="needs-write" className="card-title text-base">
          This screen needs a write session
        </h2>
        <p className="text-sm text-base-content/80">This session can only read. The runs, the audit trail and the editors need a session from the API token of the installation.</p>
        <div className="card-actions">
          <Link to="/topology" className="btn btn-primary btn-sm">
            Back to the topology
          </Link>
        </div>
      </div>
    </section>
  );
  if (!overlay) return <div className="p-6">{card}</div>;
  return <div className="absolute inset-0 z-20 grid place-items-center bg-base-200/70 p-4">{card}</div>;
}
