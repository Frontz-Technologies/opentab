// no-restricted-syntax entries for tests and e2e specs: a test never compares
// the real year or month to a number literal. Tax rules change every year, so
// such a test fails on 1 January. Shared by the apps/web and e2e eslint configs.
const READ = "/^(getFullYear|getUTCFullYear|getMonth|getUTCMonth)$/";
const message =
  "Do not compare the current year or month to a number: it breaks when the date rolls over. Pin the clock instead (vi.setSystemTime, Playwright page.clock, or pass the date in) and assert against that date.";

module.exports = [
  {
    selector: `BinaryExpression[operator=/^(===?|!==?|<=?|>=?)$/][left.callee.property.name=${READ}][right.type='Literal'][right.raw=/^\\d+$/]`,
    message,
  },
  {
    selector: `BinaryExpression[operator=/^(===?|!==?|<=?|>=?)$/][right.callee.property.name=${READ}][left.type='Literal'][left.raw=/^\\d+$/]`,
    message,
  },
  {
    selector: `CallExpression[callee.property.name=/^(toBe|toEqual|toStrictEqual)$/][arguments.0.raw=/^\\d+$/][callee.object.arguments.0.callee.property.name=${READ}]`,
    message,
  },
];
