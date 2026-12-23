// A plug-in adds to Studio what a binary built on it offers and Studio does
// not: sections of the rail with their pages, and actions on a traffic record
// and on a spec. The ent build has none. A binary that has some builds
// Studio's source with its own list (see vite.config.ts) and serves that
// build through studio.Options.Web.
import type { ComponentType, ReactNode } from 'react';

import type { SpecVersion } from '../specs/data';
import type { TrafficRecord } from '../traffic/data';

// PluginRoute is a page of a plug-in section. Its path is relative to Studio,
// such as "decode" or "decode/:id", and its first segment is the section.
export type PluginRoute = { path: string; element: ReactNode };

// PluginSection is a section of the rail. after names the section it follows,
// such as "taps"; with none, or one that does not exist, it goes last. A
// writer section is hidden from a read session, as runs and audit are.
export type PluginSection = {
  id: string;
  label: string;
  hint: string;
  icon: ComponentType<{ className?: string }>;
  after?: string;
  writer?: boolean;
  routes: PluginRoute[];
};

// A RecordAction renders a control under the raw frame of a record that a gear
// saw, or nothing for a record it does not apply to.
export type RecordAction = (rec: TrafficRecord) => ReactNode;

// A SpecAction renders a control in the header of a spec version, or nothing.
export type SpecAction = (spec: SpecVersion) => ReactNode;

export type StudioPlugin = {
  name: string;
  sections?: PluginSection[];
  recordActions?: RecordAction[];
  specActions?: SpecAction[];
};
