import { Link } from 'react-router';

import { AuditIcon, LogsIcon, MixerIcon, RailIcon, RegistryIcon, RunsIcon, ScenariosIcon, SpecsIcon, StoreIcon, TapsIcon, TopologyIcon, TrafficIcon } from './icons';
import { sectionsFor, type BuiltinSection, type Section } from './sections';

type Icon = (p: { className?: string }) => React.ReactNode;

const ICONS: Record<BuiltinSection, Icon> = {
  traffic: TrafficIcon,
  taps: TapsIcon,
  scenarios: ScenariosIcon,
  specs: SpecsIcon,
  runs: RunsIcon,
  logs: LogsIcon,
  store: StoreIcon,
  registry: RegistryIcon,
  audit: AuditIcon,
  mixer: MixerIcon,
};

const items = (canWrite: boolean) => [
  { id: null, to: '/topology', label: 'Topology', hint: 'The gears of the active scenario, on their Racks, and what joins them', Icon: TopologyIcon },
  ...sectionsFor(canWrite).map((s) => ({
    id: s.id,
    to: `/${s.id}`,
    label: s.label,
    hint: s.hint,
    Icon: (s.plugin?.icon ?? ICONS[s.id as BuiltinSection]) as Icon,
  })),
];

// The rail on the left of the canvas. Topology shows the canvas alone; a
// section opens its page over it. The rail shows its icons alone, or expanded
// with the name of each screen.
export function Rail({
  section,
  expanded,
  onExpanded,
  canWrite,
}: {
  section: Section | null;
  expanded: boolean;
  onExpanded: (expanded: boolean) => void;
  canWrite: boolean;
}) {
  // Expanded, an entry is a row with its name; collapsed, a square with a tooltip.
  const entry = expanded ? 'btn btn-ghost btn-sm w-full justify-start gap-3 px-2 font-normal' : 'btn btn-square btn-ghost btn-sm';
  const name = (text: string) => (expanded ? <span className="truncate">{text}</span> : null);
  const railText = expanded ? 'Collapse the menu' : 'Expand the menu';
  return (
    <nav
      aria-label="Screens"
      className={`flex shrink-0 flex-col gap-1 border-r border-base-300 bg-base-100 py-2 ${expanded ? 'w-44 items-stretch px-2' : 'w-12 items-center'}`}
    >
      {items(canWrite).map(({ id, to, label, hint, Icon }) => {
        const active = id === section;
        return (
          <Link
            key={to}
            to={to}
            aria-label={label}
            title={`${label}: ${hint.charAt(0).toLowerCase()}${hint.slice(1)}`}
            aria-current={active ? 'page' : undefined}
            className={`${entry} ${active ? 'btn-active text-primary' : ''}`}
          >
            <Icon className="h-5 w-5 shrink-0" />
            {name(label)}
          </Link>
        );
      })}
      <span className="mt-auto" />
      <button
        type="button"
        className={`${entry} text-base-content/70`}
        aria-pressed={expanded}
        aria-label={railText}
        title={expanded ? 'Show the icons alone' : 'Show the name of each screen'}
        onClick={() => onExpanded(!expanded)}
      >
        <RailIcon className="h-5 w-5 shrink-0" />
        {name(railText)}
      </button>
    </nav>
  );
}
