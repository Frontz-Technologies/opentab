/**
 * The submission status that drives Retry and Cancel. A submission made while
 * myDATA was on stays visible as history, but nothing can act on it once the
 * org no longer has myDATA enabled.
 */
export function mydataActionStatus(
  enabled: boolean,
  status: number | null,
): number | null {
  return enabled ? status : null;
}
