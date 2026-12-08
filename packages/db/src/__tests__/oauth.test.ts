import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { createTestDb, type TestDatabase } from "../test-utils";
import {
  users,
  oauthClient,
  oauthConsent,
  oauthAccessToken,
  oauthRefreshToken,
  oauthClientResource,
  oauthResource,
  oauthClientAssertion,
  jwks,
} from "../schema";

describe("oauth tables", () => {
  let db: TestDatabase;
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
  });
  afterAll(() => teardown());

  it("resolves every foreign key", () => {
    for (const table of [
      oauthClient,
      oauthConsent,
      oauthAccessToken,
      oauthRefreshToken,
      oauthClientResource,
      oauthResource,
      oauthClientAssertion,
      jwks,
    ]) {
      for (const fk of getTableConfig(table).foreignKeys) {
        expect(fk.reference().foreignTable).toBeDefined();
      }
    }
  });

  it("deleting a user deletes their consent, tokens and refresh tokens", async () => {
    const now = new Date();
    await db
      .insert(users)
      .values({ id: "u1", email: "u1@example.test", name: "U1" });
    await db.insert(oauthClient).values({
      id: "c1",
      clientId: "https://client.example.com/c.json",
      redirectUris: ["https://client.example.com/cb"],
    });
    await db.insert(oauthConsent).values({
      id: "k1",
      clientId: "https://client.example.com/c.json",
      userId: "u1",
      scopes: ["mcp:read"],
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(oauthRefreshToken).values({
      id: "r1",
      token: "rt",
      clientId: "https://client.example.com/c.json",
      userId: "u1",
      scopes: ["mcp:read"],
      expiresAt: now,
      createdAt: now,
    });
    await db.insert(oauthAccessToken).values({
      id: "a1",
      token: "at",
      clientId: "https://client.example.com/c.json",
      userId: "u1",
      refreshId: "r1",
      scopes: ["mcp:read"],
      expiresAt: now,
      createdAt: now,
    });

    await db.delete(users).where(eq(users.id, "u1"));

    expect(await db.select().from(oauthConsent)).toHaveLength(0);
    expect(await db.select().from(oauthRefreshToken)).toHaveLength(0);
    expect(await db.select().from(oauthAccessToken)).toHaveLength(0);
    expect(await db.select().from(oauthClient)).toHaveLength(1);
  });
});
