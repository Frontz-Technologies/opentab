import { vi } from "vitest";

// Tests that store a file have no database behind the demo lookup; no
// organisation is a demo one unless the test says so (`vi.unmock`).
vi.mock("@/lib/storage/demo-org", () => ({
  isDemoOrganisation: async () => false,
}));
