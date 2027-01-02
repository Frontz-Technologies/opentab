export const VALUE = "sample value";

/** What drizzle throws for a server error whose text quotes a value. */
export const failedQuery = (table = "contact") =>
  Object.assign(
    new Error(`Failed query: select * from "${table}" \nparams: ${VALUE}`, {
      cause: Object.assign(new Error(`invalid input: "${VALUE}"`), {
        severity: "ERROR",
        code: "22P02",
      }),
    }),
    { query: `select * from "${table}" where "id" = $1`, params: [VALUE] },
  );
