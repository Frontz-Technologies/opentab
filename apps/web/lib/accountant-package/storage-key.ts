/** Storage key of a built package ZIP. */
export function packageStorageKey(orgId: string, packageId: string): string {
  return `${orgId}/packages/${packageId}.zip`;
}
