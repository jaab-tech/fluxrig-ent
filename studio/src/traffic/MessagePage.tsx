import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';

import { Logo } from '../components/Logo';
import { where } from './data';
import { handedOff } from './handoff';
import { MessageView, shownOf, useMessage } from './MessageView';

// usePrintOpensSections opens every closed section while the page prints, so
// that the paper holds the whole message, and closes them again after.
function usePrintOpensSections() {
  useEffect(() => {
    let opened: HTMLDetailsElement[] = [];
    const before = () => {
      opened = Array.from(document.querySelectorAll<HTMLDetailsElement>('details:not([open])'));
      opened.forEach((d) => (d.open = true));
    };
    const after = () => {
      opened.forEach((d) => (d.open = false));
      opened = [];
    };
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
    };
  }, []);
}

// MessagePage shows one message on a page of its own, over the whole window,
// found by its fluxID: every port that saw it, on any Rack, and the messages
// it pairs with. It shows at once what the traffic view handed over, and adds
// what the Mixer's store keeps of the message.
export function MessagePage() {
  const params = useParams();
  const [search] = useSearchParams();
  const id = params.id ?? search.get('id') ?? '';
  const [held] = useState(() => handedOff(id) ?? []);
  const loaded = useMessage(id, held);
  const [selected, setSelected] = useState<number | null>(null);

  usePrintOpensSections();

  const shown = shownOf(loaded, id, selected, held[0]);
  const { current } = shown;
  const back = current ? `/traffic/${encodeURIComponent(current.rec.rack)}?${new URLSearchParams({ port: where(current.rec) }).toString()}` : '/topology';

  return (
    <div className="min-h-screen bg-base-200 print:min-h-0 print:bg-transparent">
      <header className="flex h-12 items-center gap-2 bg-base-100 px-3 shadow-sm print:hidden">
        <Link to="/topology" className="flex items-center gap-2 rounded" aria-label="fluxrig Studio" title="Go to the topology">
          <Logo className="h-6 w-auto" />
          <span className="text-sm font-medium text-base-content/60">Studio</span>
        </Link>
        {current ? (
          <button type="button" className="btn btn-ghost btn-sm ml-auto" onClick={() => window.print()} title="Print the message on A4, in the light theme, with every section open">
            Print
          </button>
        ) : null}
        <Link to={back} className={`btn btn-ghost btn-sm ${current ? '' : 'ml-auto'}`}>
          {current ? `Traffic on ${current.rec.rack}` : 'Topology'}
        </Link>
      </header>
      {/* On paper the header gives way to one line that names the message and where it comes from. */}
      <p className="mb-3 hidden items-center gap-2 border-b border-base-300 pb-2 text-xs text-base-content/70 print:flex">
        <Logo className="h-4 w-auto" />
        <span>Studio, message {id}</span>
        <span className="ml-auto">{window.location.host}</span>
      </p>
      <main className="mx-auto flex max-w-6xl flex-col gap-3 p-6 print:max-w-none print:p-0">
        <MessageView id={id} loaded={loaded} shown={shown} onSelect={setSelected} />
      </main>
    </div>
  );
}
