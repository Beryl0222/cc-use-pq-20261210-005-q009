/**
 * Compatibility entry point for the accessibility joint-screening feature.
 * The canonical implementation lives in ./access.js (plan parsing) and
 * ./allocate.js (combo evaluation and allocation).
 */
export * from "./access.js";
export { allocate, inspectCombo } from "./allocate.js";
export type {
  Attempt,
  Decision,
  ComboAttempt,
  ComboTrackResult,
  DeviceEvidence,
  DeviceConflict,
  DeviceUsageRow,
} from "./allocate.js";
