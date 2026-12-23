import loaded from '@studio-plugins';

import type { PluginSection, StudioPlugin } from './types';

export type { PluginRoute, PluginSection, RecordAction, SpecAction, StudioPlugin } from './types';

// PLUGINS is the list the build was made with.
export const PLUGINS: readonly StudioPlugin[] = loaded;

// pluginSections lists the sections every plug-in adds, in their order.
export function pluginSections(plugins: readonly StudioPlugin[] = PLUGINS): PluginSection[] {
  return plugins.flatMap((p) => p.sections ?? []);
}
