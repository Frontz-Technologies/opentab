type SnapshotContact = {
  displayName?: string | null;
  email?: string | null;
  vatNumber?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  postalCode?: string | null;
};

/** The client details an invoice keeps as they were when it was made. */
export function contactSnapshot(contact?: SnapshotContact) {
  return {
    contactName: contact?.displayName ?? "",
    contactEmail: contact?.email ?? "",
    contactVatNumber: contact?.vatNumber ?? "",
    contactAddress: [
      contact?.addressLine1,
      contact?.addressLine2,
      contact?.city,
      contact?.postalCode,
    ]
      .filter(Boolean)
      .join(", "),
  };
}
