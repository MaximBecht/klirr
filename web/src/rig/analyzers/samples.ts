/** A sample, or 0 if it is missing or broken. */
export function finite(v: number | undefined): number {
  return v !== undefined && Number.isFinite(v) ? v : 0;
}
