// The offline queue now lives in lib/outbox.ts (shared with the Cleaning page); kept here so existing imports work.
export { useOutbox, OUTBOX_ROUTES } from "../../lib/outbox";
export type { ActResult, ActOptions, Outbox } from "../../lib/outbox";
