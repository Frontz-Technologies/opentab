const MYDATA_CLASSIFICATION_MATRIX: Record<string, Record<string, string[]>> = {
  "1.1": {
    category1_1: ["E3_561_001"],
    category1_3: ["E3_561_001"],
  },
  "1.2": {
    category1_1: ["E3_561_003"],
    category1_3: ["E3_561_003"],
  },
  "1.3": {
    category1_1: ["E3_561_004"],
    category1_3: ["E3_561_004"],
  },
  "2.1": { category1_3: ["E3_561_001"] },
  "2.2": { category1_3: ["E3_561_003"] },
  "2.3": { category1_3: ["E3_561_004"] },
  "11.1": { category1_1: ["E3_561_002"] },
  "11.2": { category1_3: ["E3_561_002"] },
};

/**
 * Outbound rate to VAT category (AADE API document v2.0.2, table 8.2). 4% is
 * also category 10 (article 31, law 5057/2023); the rate alone cannot tell.
 */
export const MYDATA_VAT_CATEGORIES: Record<
  number,
  { category: number; label: string }
> = {
  24: { category: 1, label: "Standard 24%" },
  13: { category: 2, label: "Reduced 13%" },
  6: { category: 3, label: "Super-reduced 6%" },
  17: { category: 4, label: "Island Standard 17%" },
  9: { category: 5, label: "Island Reduced 9%" },
  4: { category: 6, label: "Island Super-reduced 4%" },
  3: { category: 9, label: "Article 31, law 5057/2023, 3%" },
  0: { category: 7, label: "Exempt 0%" },
};

/** VAT category of a rate such as "24.00", or null when myDATA has none for it. */
export function vatCategoryForRate(taxRate: string): number | null {
  return MYDATA_VAT_CATEGORIES[Number(taxRate)]?.category ?? null;
}

export function resolveClassification(
  documentType: string,
  isService: boolean,
): { category: string; type: string } {
  const matrix = MYDATA_CLASSIFICATION_MATRIX[documentType];
  if (!matrix) {
    return { category: "category1_3", type: "E3_561_001" };
  }

  // Prefer service category for services, goods for goods
  const preferredCategory = isService ? "category1_3" : "category1_1";

  if (matrix[preferredCategory]) {
    return {
      category: preferredCategory,
      type: matrix[preferredCategory][0],
    };
  }

  // Fallback to first available
  const firstCategory = Object.keys(matrix)[0];
  return {
    category: firstCategory,
    type: matrix[firstCategory][0],
  };
}
