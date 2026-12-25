/**
 * When to ask where to continue (Phase 6d-1; PRD: Conflict prompt). Pure. Every time here is
 * this device's time: the pull corrects server times before asking.
 */

/** Two places this close (or closer) resolve silently to the most recent write. */
export const CONFLICT_THRESHOLD_S = 120;

export interface ComparedPlace {
  position: number;
  finished: boolean;
  updatedAt: number;
  deletedAt?: number | null;
}

export interface ConflictInput {
  /** This device. */
  deviceId: string;
  /** The place saved here. */
  local: ComparedPlace | undefined;
  /** The place on the server. */
  incoming: ComparedPlace & { deviceId: string };
  /** When this device last pushed this book's place (or answered a prompt about it). */
  pushedAt: number | undefined;
  /** A place written here is still waiting to be sent. */
  waiting: boolean;
}

export function isConflict({ deviceId, local, incoming, pushedAt, waiting }: ConflictInput) {
  if (!local || local.deletedAt || incoming.deletedAt) return false;
  if (incoming.deviceId === deviceId) return false;
  // A place that only ever arrived from elsewhere is not "this device's" to keep.
  if (pushedAt === undefined && !waiting) return false;
  if (pushedAt !== undefined && incoming.updatedAt <= pushedAt) return false;
  if (local.finished && incoming.finished) return false;
  return Math.abs(incoming.position - local.position) > CONFLICT_THRESHOLD_S;
}
