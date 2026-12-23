// The icons of the rail, drawn for Studio. Each one is a 24 by 24 outline
// in the colour of the text around it.

type IconProps = { className?: string };

function Outline({ className, children }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ?? 'h-5 w-5'}
    >
      {children}
    </svg>
  );
}

// Three nodes and the wires between them.
export function TopologyIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <rect x="3" y="4" width="6" height="5" rx="1" />
      <rect x="15" y="4" width="6" height="5" rx="1" />
      <rect x="9" y="15" width="6" height="5" rx="1" />
      <path d="M9 6.5h6M6 9v3.5h6V15M18 9v3.5h-6" />
    </Outline>
  );
}

// A document with its lines.
export function ScenariosIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4M9 12h6M9 15.5h6M9 19h3" />
    </Outline>
  );
}

// A message laid out in its fields, as a spec describes it.
export function SpecsIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <rect x="4" y="4" width="16" height="16" rx="1.5" />
      <path d="M4 9h16M4 14h16M9 4v16" />
    </Outline>
  );
}

// Messages that go one way and come back the other.
export function TrafficIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <path d="M4 8h13M14 5l3 3-3 3M20 16H7M10 13l-3 3 3 3" />
    </Outline>
  );
}

// A pipe with a valve on it.
export function TapsIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <path d="M3 14h18M3 18h18" />
      <path d="M12 14V8M8 6h8" />
    </Outline>
  );
}

// A frame of bytes over the fields read from it.
// A gauge with its needle.
export function RunsIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <path d="M4 17a8 8 0 1 1 16 0" />
      <path d="M12 17l4-5" />
      <circle cx="12" cy="17" r="1" />
    </Outline>
  );
}

// A shield with a tick.
export function AuditIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" />
      <path d="M9 12l2 2 4-4" />
    </Outline>
  );
}

// Lines of text, the first marked: the log lines and their severity.
export function LogsIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <circle cx="5" cy="6" r="1.25" />
      <path d="M9 6h11M4 12h16M4 18h12" />
    </Outline>
  );
}

// A stack of three discs: the content store.
export function StoreIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <ellipse cx="12" cy="5.5" rx="7" ry="2.5" />
      <path d="M5 5.5v13c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-13M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" />
    </Outline>
  );
}

// A card index: the records of the registry.
export function RegistryIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <rect x="4" y="5" width="16" height="14" rx="1.5" />
      <path d="M4 9.5h16M8 13h3M8 16h6" />
      <circle cx="16.5" cy="14.5" r="1.25" />
    </Outline>
  );
}

// Three faders of a mixing desk.
export function MixerIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <path d="M6 4v16M12 4v16M18 4v16" />
      <rect x="4" y="13" width="4" height="3" rx="0.75" />
      <rect x="10" y="7" width="4" height="3" rx="0.75" />
      <rect x="16" y="15" width="4" height="3" rx="0.75" />
    </Outline>
  );
}

// Two panels side by side, for docking the sheet to one side.
export function DockIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <rect x="3" y="4" width="18" height="16" rx="1.5" />
      <path d="M12 4v16" />
    </Outline>
  );
}

// One wide panel, for widening the sheet again.
export function FullIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
    </Outline>
  );
}

export function WidenIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <rect x="3" y="4" width="18" height="16" rx="1.5" />
      <path d="M7 12h10M7 12l2.5-2.5M7 12l2.5 2.5M17 12l-2.5-2.5M17 12l-2.5 2.5" />
    </Outline>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <path d="M6 6l12 12M18 6L6 18" />
    </Outline>
  );
}

// A frame with a column on its left: the rail, with its labels or without.
export function RailIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </Outline>
  );
}
