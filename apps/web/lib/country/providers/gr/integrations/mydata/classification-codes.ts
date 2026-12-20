import type { MyDataClassification } from "./types";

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
  0: { category: 7, label: "Exempt 0%" },
};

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
