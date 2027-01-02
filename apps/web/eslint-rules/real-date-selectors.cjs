// A test never compares today's year or month to a number literal: it fails on 1 January.
// Only `new Date()` and `new Date(Date.now())` count as today. Shared by both eslint configs.
const message =
  "Do not compare the current year or month to a number: it breaks when the date rolls over. Pin the clock instead (vi.setSystemTime, Playwright page.clock, or pass the date in) and assert against that date.";

const READ = "/^(getFullYear|getUTCFullYear|getMonth|getUTCMonth)$/";
const NUMBER = "/^\\d+$/";
const COMPARE = "/^(===?|!==?|<=?|>=?)$/";
const MATCHERS =
  "/^(toBe|toEqual|toStrictEqual|toBeGreaterThan|toBeGreaterThanOrEqual|toBeLessThan|toBeLessThanOrEqual)$/";

/** Conditions for the node at `p` to be a `getFullYear()`-style call on today. */
function todayRead(p) {
  const r = `${p}.callee.object`;
  const date = `[${r}.type='NewExpression'][${r}.callee.name='Date']`;
  return [
    `[${p}.callee.property.name=${READ}]${date}[${r}.arguments.length=0]`,
    `[${p}.callee.property.name=${READ}]${date}[${r}.arguments.0.callee.object.name='Date'][${r}.arguments.0.callee.property.name='now']`,
  ];
}

// The read itself, or the read in `read + 1` (month numbers).
const wrap = (p) => [p, `${p}.left`];

const selectors = [];
for (const [mine, other] of [
  ["left", "right"],
  ["right", "left"],
]) {
  for (const p of wrap(mine)) {
    for (const read of todayRead(p)) {
      selectors.push(
        `BinaryExpression[operator=${COMPARE}]${read}[${other}.type='Literal'][${other}.raw=${NUMBER}]`,
      );
    }
  }
}
// expect(today.getFullYear()).toBe(2026), also after `.not`
for (const e of ["callee.object", "callee.object.object"]) {
  for (const p of wrap(`${e}.arguments.0`)) {
    for (const read of todayRead(p)) {
      selectors.push(
        `CallExpression[callee.property.name=${MATCHERS}][arguments.0.raw=${NUMBER}]${read}`,
      );
    }
  }
}

module.exports = selectors.map((selector) => ({ selector, message }));
