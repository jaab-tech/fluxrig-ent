import { Fragment, lazy, Suspense, useCallback, useRef } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';

import { Logo } from '../components/Logo';
import { clamp, useElementWidth, useStoredWidth } from '../components/resize';
import { useNarrow } from '../components/useNarrow';
import { useStoredFlag } from '../components/useStoredFlag';
import { HealthProvider } from '../health/health';
import { LiveRunsProvider } from '../runs/live';
import { DOCS_URL, guide } from '../session/guide';
import { useCanWrite, useSession } from '../session/SessionProvider';
import { ThemeToggle } from '../theme/ThemeToggle';
import { Rail } from './Rail';
import { RetryNotice } from './RetryNotice';
import { NeedsWrite } from './NeedsWrite';
import { closeTo, isWriterSection, sectionOf, sheetOpen, type BuiltinSection, type Section } from './sections';
import { BESIDE_DOCKED, Sheet, SHEET_MIN } from './Sheet';
import { BuildVersion } from './BuildVersion';
import { VersionNotice } from './VersionNotice';

// The strip of the canvas a wide sheet leaves in view, and the least of the
// canvas a docked sheet leaves.
const CANVAS_STRIP = 48;
const CANVAS_MIN = 160;

// The topology brings the layout engine, most of the bundle; the sections load
// when the operator opens them.
// What the badge of a read session says under the pointer: what it cannot do,
// and that a session from the API token of the installation can.
const READ_ONLY =
  'This session can only read: it changes nothing. A session from the API token of the installation also edits scenarios and test cases, activates versions, approves Racks, opens taps, starts test runs and reads the audit trail.';

// The guide the serving binary names, read once from the page.
const pageGuide = guide();

const Topology = lazy(() => import('../topology/Topology').then((m) => ({ default: m.Topology })));
const RunsProvider = lazy(() => import('../runs/Runs').then((m) => ({ default: m.RunsProvider })));
const LogsProvider = lazy(() => import('../logs/Logs').then((m) => ({ default: m.LogsProvider })));
const StoreProvider = lazy(() => import('../store/Store').then((m) => ({ default: m.StoreProvider })));
const RegistryProvider = lazy(() => import('../registry/Registry').then((m) => ({ default: m.RegistryProvider })));

type Children = { children: React.ReactNode };

// What a section shares between its page and the items it opens.
// A plug-in section shares nothing through Studio, so it has none.
const PROVIDERS: Record<BuiltinSection, React.ComponentType<Children>> = {
  traffic: Fragment,
  taps: Fragment,
  scenarios: Fragment,
  specs: Fragment,
  runs: RunsProvider,
  logs: LogsProvider,
  store: StoreProvider,
  registry: RegistryProvider,
  audit: Fragment,
  mixer: Fragment,
};

const spinner = (label: string) => <span className="loading loading-spinner m-4" role="status" aria-label={label} />;

// The page of a section, over the canvas. The canvas is not inside this
// layer, so opening another section does not draw it again.
function Layer({ section, children }: { section: Section } & Children) {
  const Provider = PROVIDERS[section as BuiltinSection] ?? Fragment;
  return (
    <Suspense fallback={spinner('Loading the screen')}>
      <Provider>{children}</Provider>
    </Suspense>
  );
}

// HeaderLinks are the links of the header: the guide, the docs, the theme and
// the sign-out.
function HeaderLinks({ onSignOut }: { onSignOut: () => Promise<void> }) {
  return (
    <>
      {pageGuide ? (
        <a className="btn btn-ghost btn-sm" href={pageGuide.url} title="Back to the page that introduces this Studio">
          {pageGuide.label}
        </a>
      ) : null}
      <a className="btn btn-ghost btn-sm" href={DOCS_URL} target="_blank" rel="noopener noreferrer" title="The fluxrig documentation, in a new tab">
        Docs
      </a>
      <ThemeToggle />
      <button type="button" className="btn btn-ghost btn-sm" title="End this session in this browser" onClick={() => void onSignOut()}>
        Sign out
      </button>
    </>
  );
}

// HeaderMenu holds the links of the header on a phone, where they do not fit.
function HeaderMenu({ children }: { children: React.ReactNode }) {
  return (
    <details className="dropdown dropdown-end">
      <summary className="btn btn-ghost btn-sm">Menu</summary>
      <div className="dropdown-content z-40 mt-1 flex w-56 flex-col items-start gap-2 rounded-box bg-base-100 p-3 shadow-lg">{children}</div>
    </details>
  );
}

// Shell is Studio once signed in: a header, the rail, and the canvas, with
// the page of a section or an item of it in a sheet over the canvas.
// The latest health check of the Mixer is shared by the header and the canvas.
export function Shell() {
  return (
    <HealthProvider>
      <Frame />
    </HealthProvider>
  );
}

function Frame() {
  const { signOut } = useSession();
  const canWrite = useCanWrite();
  const location = useLocation();
  const navigate = useNavigate();
  const section = sectionOf(location.pathname);
  const sheet = sheetOpen(location.pathname);
  const [docked, setDocked] = useStoredFlag('fluxrig.studio.sheet.docked', false);
  const [full, setFull] = useStoredFlag('fluxrig.studio.sheet.full', false);
  const [railExpanded, setRailExpanded] = useStoredFlag('fluxrig.studio.rail.expanded', false);
  // A section that a read session cannot open is not drawn at all, so that
  // nothing of it asks the Mixer.
  const blocked = section !== null && isWriterSection(section) && !canWrite;
  // On a phone a sheet covers the whole width.
  const narrow = useNarrow();
  const main = useRef<HTMLElement>(null);
  const space = useElementWidth(main);
  const [storedWide, setWideWidth] = useStoredWidth('fluxrig.studio.sheet.width');
  const [storedDocked, setDockedWidth] = useStoredWidth('fluxrig.studio.sheet.docked.width');
  // A width chosen on a wider screen is kept inside what this one has.
  const canvasLeft = 0;
  const sheetMax = docked ? space - canvasLeft - CANVAS_MIN : space - CANVAS_STRIP;
  const storedSheet = docked ? storedDocked : storedWide;
  const sheetWidth = storedSheet === null ? null : clamp(storedSheet, SHEET_MIN, sheetMax);

  const close = useCallback(() => {
    void navigate({ pathname: closeTo(location.pathname), search: location.search });
  }, [navigate, location.pathname, location.search]);

  const content = sheet ? (
    <Sheet
      docked={docked}
      onDock={setDocked}
      full={full || narrow}
      phone={narrow}
      onFull={setFull}
      onClose={close}
      left={canvasLeft + CANVAS_STRIP}
      fullLeft={narrow ? 0 : canvasLeft}
      width={sheetWidth}
      maxWidth={sheetMax}
      onWidth={docked ? setDockedWidth : setWideWidth}
    >
      <Suspense fallback={spinner('Loading the screen')}>
        <Outlet />
      </Suspense>
    </Sheet>
  ) : (
    // Without a sheet the route has no content, or it sends to another address.
    <Outlet />
  );

  return (
    <LiveRunsProvider enabled={canWrite}>
      <div className="flex h-screen flex-col bg-base-200">
        <header className="z-30 flex h-12 shrink-0 items-center gap-2 bg-base-100 px-3 shadow-sm">
          <Link to="/topology" className="flex items-center gap-2 rounded" aria-label="fluxrig Studio" title="Go to the topology">
            <Logo className="h-6 w-auto" />
            <span className="text-sm font-medium text-base-content/60">Studio</span>
          </Link>
          <BuildVersion />
          {canWrite ? null : (
            <span className="badge badge-outline badge-sm" title={READ_ONLY}>
              Read only
            </span>
          )}
          <span className="ml-auto flex min-w-0 items-center gap-1">
            <VersionNotice />
            <RetryNotice />
            {narrow ? (
              <HeaderMenu>
                <HeaderLinks onSignOut={signOut} />
              </HeaderMenu>
            ) : (
              <HeaderLinks onSignOut={signOut} />
            )}
          </span>
        </header>
        <div className="flex min-h-0 flex-1">
          <Rail
            section={section}
            expanded={railExpanded}
            onExpanded={setRailExpanded}
            canWrite={canWrite}
          />
          <main ref={main} className="relative min-w-0 flex-1 overflow-hidden">
            <div
              // A sheet that covers the canvas takes the keyboard from it.
              inert={sheet && (!docked || full || narrow)}
              className={`absolute inset-y-0 ${sheet && docked && !full ? (sheetWidth === null ? BESIDE_DOCKED : '') : 'right-0'}`}
              style={{ left: canvasLeft, ...(sheet && docked && !full && sheetWidth !== null ? { right: sheetWidth } : {}) }}
            >
              <Suspense fallback={spinner('Loading the topology')}>
                <Topology crowded={sheet && docked && !full} />
              </Suspense>
            </div>
            {blocked ? (
              <NeedsWrite overlay />
            ) : section ? (
              <Layer key={section} section={section}>
                {content}
              </Layer>
            ) : (
              content
            )}
          </main>
        </div>
      </div>
    </LiveRunsProvider>
  );
}
