// What a sample player does, as the engine tells it and as the screen shows it.

export interface PlayerStatus {
  playing: boolean;
  /** Where it plays, and how long the recording is, in seconds. */
  position: number;
  length: number;
}

/** Reads what the engine says of a sample player (`klirr_rig::PlayerNode::status`). */
export function playerStatus(values: Float32Array | undefined): PlayerStatus | null {
  const [playing, position, length] = values ?? [];
  if (playing === undefined || position === undefined || length === undefined) return null;
  return { playing: playing === 1, position, length };
}

/** Minutes and seconds, e.g. `0:07`. */
function clock(seconds: number): string {
  const s = Math.floor(seconds);
  return `${String(Math.floor(s / 60))}:${String(s % 60).padStart(2, '0')}`;
}

/** The line that says where it is; empty before anything was loaded. */
export function playerText(status: PlayerStatus | null): string {
  if (!status) return '';
  // It starts from the beginning again, so a stopped one is nowhere.
  return `${clock(status.playing ? status.position : 0)} / ${clock(status.length)}`;
}

/** How much of the bar is filled, 0 to 1. */
export function playerProgress(status: PlayerStatus | null): number {
  if (!status?.playing || status.length === 0) return 0;
  return Math.min(1, status.position / status.length);
}
