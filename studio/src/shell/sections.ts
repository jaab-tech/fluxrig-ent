// Studio is one canvas. A section of the rail opens its page in a sheet over
// it, and an item of a section opens in the same sheet. The URL says which:
// the first segment names the section, and anything after it is the item.

// The hint of each section is what a pointer that rests on it reads.
export const SECTIONS = [
  { id: 'traffic', label: 'Traffic', hint: 'The messages that cross the ports of every Rack or of one, and one message by its ID' },
  { id: 'taps', label: 'Taps', hint: 'The taps open on each Rack, who holds them, and the records the Mixer stores of them' },
  { id: 'scenarios', label: 'Scenarios', hint: 'Each scenario, with its latest version and the one that is active' },
  { id: 'specs', label: 'Specs', hint: 'Each spec, its versions, its document and its protocol reference' },
  { id: 'runs', label: 'Runs', hint: 'The runs going on and the runs recorded, with their results' },
  { id: 'logs', label: 'Logs', hint: 'The log lines of the Mixer and the Racks, to filter and search' },
  { id: 'store', label: 'Store', hint: 'The specs and scenarios the Mixer keeps, by name' },
  { id: 'registry', label: 'Registry', hint: 'Every node and entity of the registry in one table, with its traffic, and the gear types this Mixer can run' },
  { id: 'audit', label: 'Audit', hint: 'The signed record of what each session did' },
  { id: 'mixer', label: 'Mixer', hint: 'The state of the Mixer, its metrics, and its totals of the last hour' },
] as const;

export type Section = (typeof SECTIONS)[number]['id'];

// The sections a read session does not see: the runs and the audit trail read
// the trail, which the Mixer refuses to a reader.
export const WRITER_SECTIONS: ReadonlySet<Section> = new Set<Section>(['runs', 'audit']);

// sectionsFor gives the sections of the rail for a session.
export function sectionsFor(canWrite: boolean) {
  return SECTIONS.filter((s) => canWrite || !WRITER_SECTIONS.has(s.id));
}

const segments = (pathname: string) => pathname.split('/').filter(Boolean);

// sectionOf names the section a path belongs to, or null for the canvas alone.
export function sectionOf(pathname: string): Section | null {
  const first = segments(pathname)[0];
  return SECTIONS.some((s) => s.id === first) ? (first as Section) : null;
}

// sheetOpen says whether the path shows something over the canvas. Every
// section is a page of its own, with no sidebar, so a section, an item of it,
// and the protocol reference of a gear all open the sheet.
export function sheetOpen(pathname: string): boolean {
  const parts = segments(pathname);
  if (parts[0] === 'spec') return parts.length > 1;
  return sectionOf(pathname) !== null;
}

// closeTo is where closing the sheet goes: from an item, its section; from a
// section, the canvas.
export function closeTo(pathname: string): string {
  const section = sectionOf(pathname);
  return section && segments(pathname).length > 1 ? `/${section}` : '/topology';
}
