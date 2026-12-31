import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';

import { SignIn } from './screens/SignIn';
import { SpecReference } from './screens/SpecReference';
import { TrafficSheet } from './traffic/Traffic';
import { pluginSections } from './plugins';
import { SessionProvider, useCanWrite, useSession } from './session/SessionProvider';
import { NeedsWrite } from './shell/NeedsWrite';
import { Shell } from './shell/Shell';
import { ThemeProvider } from './theme/ThemeProvider';

// What opens in the sheet: the page of each section and the items it opens.
// Each loads on demand: the editors bring CodeMirror.
const ScenariosPage = lazy(() => import('./scenarios/ScenarioList').then((m) => ({ default: m.ScenariosPage })));
const SpecsPage = lazy(() => import('./specs/SpecList').then((m) => ({ default: m.SpecsPage })));
const RunsPage = lazy(() => import('./runs/Runs').then((m) => ({ default: m.RunsPage })));
const LogsPage = lazy(() => import('./logs/Logs').then((m) => ({ default: m.LogsPage })));
const StorePage = lazy(() => import('./store/Store').then((m) => ({ default: m.StorePage })));
const TapManagerPage = lazy(() => import('./traffic/TapManager').then((m) => ({ default: m.TapManagerPage })));
const ScenarioDetail = lazy(() => import('./scenarios/ScenarioDetail').then((m) => ({ default: m.ScenarioDetail })));
const ScenarioEditor = lazy(() => import('./scenarios/ScenarioEditor').then((m) => ({ default: m.ScenarioEditor })));
const SpecDetail = lazy(() => import('./specs/SpecDetail').then((m) => ({ default: m.SpecDetail })));
const SpecEditor = lazy(() => import('./specs/SpecEditor').then((m) => ({ default: m.SpecEditor })));
const TestCaseEditor = lazy(() => import('./scenarios/TestCaseEditor').then((m) => ({ default: m.TestCaseEditor })));
const RunDetail = lazy(() => import('./runs/RunDetail').then((m) => ({ default: m.RunDetail })));
const LiveRunSheet = lazy(() => import('./runs/Runs').then((m) => ({ default: m.LiveRunSheet })));
const StartRunSheet = lazy(() => import('./runs/Runs').then((m) => ({ default: m.StartRunSheet })));
const LogLines = lazy(() => import('./logs/Logs').then((m) => ({ default: m.LogLines })));
const LogTail = lazy(() => import('./logs/Tail').then((m) => ({ default: m.LogTail })));
const StoreVersion = lazy(() => import('./store/Store').then((m) => ({ default: m.StoreVersion })));
const RegistryPage = lazy(() => import('./registry/Registry').then((m) => ({ default: m.RegistryPage })));
const OldRegistryAddress = lazy(() => import('./registry/Registry').then((m) => ({ default: m.OldRegistryAddress })));
const MixerPage = lazy(() => import('./mixer/Mixer').then((m) => ({ default: m.MixerPage })));
const AuditPage = lazy(() => import('./audit/Audit').then((m) => ({ default: m.AuditPage })));
const ControlsPage = lazy(() => import('./audit/Controls').then((m) => ({ default: m.ControlsPage })));
const OldAuditAddress = lazy(() => import('./audit/Audit').then((m) => ({ default: m.OldAuditAddress })));
const MessagePage = lazy(() => import('./traffic/MessagePage').then((m) => ({ default: m.MessagePage })));

function Gate() {
  const { state } = useSession();
  const canWrite = useCanWrite();
  // What a read session cannot use says so, and asks the Mixer for nothing:
  // the editors, the runs and the audit trail. The Mixer refuses them to a
  // reader anyway.
  const writer = (element: React.ReactNode) => (canWrite ? element : <NeedsWrite />);
  if (state.status === 'checking') {
    return (
      <main className="grid min-h-screen place-items-center">
        <span className="loading loading-spinner" role="status" aria-label="Checking the session" />
      </main>
    );
  }
  if (state.status === 'signed-out') {
    return <SignIn reason={state.reason} />;
  }
  // The canvas is always there. The element of the route is what opens in
  // the sheet over it: the page of a section, or an item of it.
  return (
    <Routes>
      {/* One message on a page of its own, over the whole window, by its
          fluxID. The traffic address is the one an earlier build gave. */}
      {['id/:id', 'traffic/:rack/message'].map((path) => (
        <Route
          key={path}
          path={path}
          element={
            <Suspense fallback={<span className="loading loading-spinner" role="status" aria-label="Loading" />}>
              <MessagePage />
            </Suspense>
          }
        />
      ))}
      <Route element={<Shell />}>
        <Route index element={<Navigate to="/topology" replace />} />
        <Route path="topology" element={null} />
        <Route path="spec/:gear" element={<SpecReference />} />
        <Route path="traffic" element={<TrafficSheet />} />
        <Route path="traffic/:rack" element={<TrafficSheet />} />
        <Route path="taps" element={<TapManagerPage />} />
        <Route path="scenarios" element={<ScenariosPage />} />
        <Route path="scenarios/:name" element={<ScenarioDetail />} />
        <Route path="scenarios/:name/yaml" element={writer(<ScenarioEditor />)} />
        <Route path="scenarios/:name/edit" element={writer(<TestCaseEditor />)} />
        <Route path="specs" element={<SpecsPage />} />
        <Route path="specs/:name" element={<SpecDetail />} />
        <Route path="specs/:name/yaml" element={writer(<SpecEditor />)} />
        <Route path="runs" element={writer(<RunsPage />)} />
        <Route path="runs/new" element={writer(<StartRunSheet />)} />
        <Route path="runs/live/:controller/:run" element={writer(<LiveRunSheet />)} />
        <Route path="runs/:id" element={writer(<RunDetail />)} />
        <Route path="logs" element={<LogsPage />} />
        <Route path="logs/lines" element={<LogLines />} />
        <Route path="logs/live" element={<LogTail />} />
        <Route path="store" element={<StorePage />} />
        <Route path="store/:kind/:name/:tag" element={<StoreVersion />} />
        <Route path="registry" element={<RegistryPage />} />
        <Route path="registry/entity/:id" element={<OldRegistryAddress view="entities" />} />
        <Route path="registry/gear/:id" element={<OldRegistryAddress view="types" />} />
        <Route path="mixer" element={<MixerPage />} />
        <Route path="audit" element={writer(<AuditPage />)} />
        <Route path="audit/controls" element={writer(<ControlsPage />)} />
        <Route path="audit/:seq" element={writer(<OldAuditAddress />)} />
        {/* The pages of the plug-ins this build was made with. */}
        {pluginSections().flatMap((p) =>
          p.routes.map((r) => <Route key={r.path} path={r.path} element={p.writer ? writer(r.element) : r.element} />),
        )}
        <Route path="*" element={<Navigate to="/topology" replace />} />
      </Route>
    </Routes>
  );
}

export function App({ basename = '/studio' }: { basename?: string }) {
  return (
    <ThemeProvider>
      <BrowserRouter basename={basename}>
        <SessionProvider>
          <Gate />
        </SessionProvider>
      </BrowserRouter>
    </ThemeProvider>
  );
}
