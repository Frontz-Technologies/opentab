// Fictional cases for the old-against-new comparison. Eight invoices, then the same eight as credit notes.

export interface CaseLine {
  name: string;
  quantity: string;
  unitPrice: string;
  unit: "item" | "hour" | "day" | "service" | "kg" | null;
  taxRate: string;
}

export interface ComparisonCase {
  name: string;
  creditNote: boolean;
  currency: "EUR" | "USD";
  exchangeRate: string;
  pricesIncludeTax: boolean;
  lines: CaseLine[];
  counterparty: {
    name: string;
    taxId: string | null;
    country: string;
    postalCode: string;
    city: string;
  };
}

const GR_CLIENT = {
  name: "Alpha Trading SA",
  taxId: "123456789",
  country: "GR",
  postalCode: "11111",
  city: "Athens",
};
const DE_CLIENT = {
  name: "Nordwind GmbH",
  taxId: "DE123456789",
  country: "DE",
  postalCode: "10115",
  city: "Berlin",
};
const FR_CLIENT = {
  name: "Delta Services SARL",
  taxId: null,
  country: "FR",
  postalCode: "75001",
  city: "Paris",
};
const GR_CLIENT_2 = {
  name: "Epsilon Logistics SA",
  taxId: "987654321",
  country: "GR",
  postalCode: "11111",
  city: "Athens",
};

const eur = { currency: "EUR", exchangeRate: "1" } as const;

const BASE_CASES: ComparisonCase[] = [
  {
    name: "single line 24% goods",
    creditNote: false,
    ...eur,
    pricesIncludeTax: false,
    lines: [
      {
        name: "Steel brackets",
        quantity: "4",
        unitPrice: "12.50",
        unit: "item",
        taxRate: "24",
      },
    ],
    counterparty: GR_CLIENT,
  },
  {
    name: "three lines of 10.02 at 24%",
    creditNote: false,
    ...eur,
    pricesIncludeTax: false,
    lines: [
      {
        name: "Cable reel",
        quantity: "1",
        unitPrice: "10.02",
        unit: "item",
        taxRate: "24",
      },
      {
        name: "Junction box",
        quantity: "1",
        unitPrice: "10.02",
        unit: "item",
        taxRate: "24",
      },
      {
        name: "Mounting kit",
        quantity: "1",
        unitPrice: "10.02",
        unit: "item",
        taxRate: "24",
      },
    ],
    counterparty: GR_CLIENT,
  },
  {
    name: "several rates 24, 13 and 6",
    creditNote: false,
    ...eur,
    pricesIncludeTax: false,
    lines: [
      {
        name: "Office desk",
        quantity: "2",
        unitPrice: "85.00",
        unit: "item",
        taxRate: "24",
      },
      {
        name: "Printing service",
        quantity: "3",
        unitPrice: "14.40",
        unit: "service",
        taxRate: "13",
      },
      {
        name: "Fresh produce",
        quantity: "1.5",
        unitPrice: "6.20",
        unit: "kg",
        taxRate: "6",
      },
    ],
    counterparty: GR_CLIENT,
  },
  {
    name: "prices with VAT",
    creditNote: false,
    ...eur,
    pricesIncludeTax: true,
    lines: [
      {
        name: "Monitor 24 inch",
        quantity: "2",
        unitPrice: "124.00",
        unit: "item",
        taxRate: "24",
      },
      {
        name: "Catering service",
        quantity: "1",
        unitPrice: "56.50",
        unit: "service",
        taxRate: "13",
      },
    ],
    counterparty: GR_CLIENT,
  },
  {
    name: "USD service",
    creditNote: false,
    currency: "USD",
    exchangeRate: "1.1",
    pricesIncludeTax: false,
    lines: [
      {
        name: "Consulting package",
        quantity: "1",
        unitPrice: "450.00",
        unit: "service",
        taxRate: "24",
      },
    ],
    counterparty: GR_CLIENT,
  },
  {
    name: "German client with tax ID, hourly service",
    creditNote: false,
    ...eur,
    pricesIncludeTax: false,
    lines: [
      {
        name: "Technical support",
        quantity: "3.5",
        unitPrice: "48.00",
        unit: "hour",
        taxRate: "24",
      },
    ],
    counterparty: DE_CLIENT,
  },
  {
    name: "French client without tax ID",
    creditNote: false,
    ...eur,
    pricesIncludeTax: false,
    lines: [
      {
        name: "Ceramic tiles",
        quantity: "12",
        unitPrice: "9.90",
        unit: "item",
        taxRate: "24",
      },
    ],
    counterparty: FR_CLIENT,
  },
  {
    name: "services and goods together",
    creditNote: false,
    ...eur,
    pricesIncludeTax: false,
    lines: [
      {
        name: "On-site installation",
        quantity: "2.5",
        unitPrice: "33.33",
        unit: "day",
        taxRate: "24",
      },
      {
        name: "Spare parts",
        quantity: "3",
        unitPrice: "7.77",
        unit: "item",
        taxRate: "24",
      },
    ],
    counterparty: GR_CLIENT_2,
  },
];

export const CASES: ComparisonCase[] = [
  ...BASE_CASES,
  ...BASE_CASES.map((c) => ({ ...c, creditNote: true })),
];
