// What calm-diagram imports from @finos/calm-models/types. The package's own
// index also exports the model classes, which the diagram does not use and the
// Studio does not vendor, so this file names the two sources of the types.
export type * from '../../third_party/finos-calm/calm-models/src/types/core-types';
export type { CalmFlowSchema } from '../../third_party/finos-calm/calm-models/src/types/flow-types';
