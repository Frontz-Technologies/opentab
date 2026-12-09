import { describe, it, expect } from "vitest";
import { getTableName } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { aiChatThreads } from "../schema/index";

describe("ai_chat_thread schema", () => {
  it("links to the organisation and the user, and is indexed per user", () => {
    const config = getTableConfig(aiChatThreads);
    expect(
      config.foreignKeys.map((fk) => [
        fk.reference().columns[0].name,
        getTableName(fk.reference().foreignTable),
      ]),
    ).toEqual([
      ["org_id", "organisation"],
      ["user_id", "user"],
    ]);
    expect(
      config.indexes.map((index) =>
        index.config.columns.map((column) => (column as { name: string }).name),
      ),
    ).toEqual([["org_id", "user_id", "updated_at"]]);
  });
});
