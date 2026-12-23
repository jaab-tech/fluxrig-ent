// Studio is one canvas. A section of the rail opens its page in a sheet over
// it, and an item of a section opens in the same sheet. The URL says which:
// the first segment names the section, and anything after it is the item.

import { pluginSections, type PluginSection, type StudioPlugin } from '../plugins';

// The hint of each section is what a pointer that rests on it reads.
export const BUILTIN_SECTIONS = [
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

export type BuiltinSection = (typeof BUILTIN_SECTIONS)[number]['id'];

// A section is a built-in one or one a plug-in adds.
export type Section = string;

// SectionEntry is a section of the rail, built-in or from a plug-in.
export type SectionEntry = { id: Section; label: string; hint: string; writer: boolean; plugin?: PluginSection };

// The sections a read session does not see: the runs and the audit trail read
// the trail, which the Mixer refuses to a reader.
const WRITER_BUILTIN: ReadonlySet<string> = new Set<BuiltinSection>(['runs', 'audit']);

// sectionList gives every section in the order of the rail: the built-in
// ones, and each plug-in section after the one it names, or last.
export function sectionList(plugins?: readonly StudioPlugin[]): SectionEntry[] {
  const out: SectionEntry[] = BUILTIN_SECTIONS.map((s) => ({ ...s, writer: WRITER_BUILTIN.has(s.id) }));
  for (const p of pluginSections(plugins)) {
    if (out.some((s) => s.id === p.id)) continue;
    const entry: SectionEntry = { id: p.id, label: p.label, hint: p.hint, writer: Boolean(p.writer), plugin: p };
    const at = p.after ? out.findIndex((s) => s.id === p.after) : -1;
    if (at < 0) out.push(entry);
    else out.splice(at + 1, 0, entry);
  }
  return out;
}

const SECTIONS = sectionList();

// isWriterSection says whether a read session is kept out of a section.
export function isWriterSection(id: Section, sections: readonly SectionEntry[] = SECTIONS): boolean {
  return sections.some((s) => s.id === id && s.writer);
}

// sectionsFor gives the sections of the rail for a session.
export function sectionsFor(canWrite: boolean, sections: readonly SectionEntry[] = SECTIONS) {
  return sections.filter((s) => canWrite || !s.writer);
}

const segments = (pathname: string) => pathname.split('/').filter(Boolean);

// sectionOf names the section a path belongs to, or null for the canvas alone.
export function sectionOf(pathname: string, sections: readonly SectionEntry[] = SECTIONS): Section | null {
  const first = segments(pathname)[0];
  return sections.some((s) => s.id === first) ? first : null;
}

// sheetOpen says whether the path shows something over the canvas. Every
// section is a page of its own, with no sidebar, so a section, an item of it,
// and the protocol reference of a gear all open the sheet.
export function sheetOpen(pathname: string, sections: readonly SectionEntry[] = SECTIONS): boolean {
  const parts = segments(pathname);
  if (parts[0] === 'spec') return parts.length > 1;
  return sectionOf(pathname, sections) !== null;
}

// closeTo is where closing the sheet goes: from an item, its section; from a
// section, the canvas.
export function closeTo(pathname: string, sections: readonly SectionEntry[] = SECTIONS): string {
  const section = sectionOf(pathname, sections);
  return section && segments(pathname).length > 1 ? `/${section}` : '/topology';
}
