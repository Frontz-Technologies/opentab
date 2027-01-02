// A comment holds at most two lines of text. A longer one needs an eslint disable
// directive on the line above it, with `-- <reason>`.
const DIRECTIVE = /^[\s*]*(eslint|global\b|@ts-|prettier-ignore)/;
const LICENCE = /@license|@preserve|SPDX-|Copyright \(c\)/i;

/** Text lines of one comment: no delimiters, empty lines, bare tags or `@example`. */
function textLines(comment) {
  let example = false;
  return comment.value.split("\n").filter((line) => {
    const text = line.replace(/^[\s*]+/, "").trim();
    if (text.startsWith("@")) example = text.startsWith("@example");
    return !example && text !== "" && !/^@\w+$/.test(text);
  }).length;
}

module.exports = {
  meta: {
    type: "suggestion",
    schema: [
      {
        type: "object",
        properties: { max: { type: "integer", minimum: 1 } },
        additionalProperties: false,
      },
    ],
    messages: {
      tooLong:
        "Comment has {{count}} lines of text, at most {{max}}. Shorten it. Only a law, race, security, tenancy or database trap may stay longer: // eslint-disable-next-line {{id}} -- <reason>",
      noReason:
        "Write why this comment must be long: // eslint-disable-next-line {{id}} -- <reason>",
    },
  },
  create(context) {
    const max = context.options[0]?.max ?? 2;
    const source = context.sourceCode;
    const comments = source
      .getAllComments()
      .filter((c) => c.type !== "Shebang");
    if (/@generated|DO NOT EDIT/.test(comments[0]?.value ?? "")) return {};

    const ownLine = (c) =>
      source.lines[c.loc.start.line - 1].slice(0, c.loc.start.column).trim() ===
      "";

    return {
      Program() {
        // A block comment is one group, `//` lines directly below each other another.
        const groups = [];
        let previous;
        for (const comment of comments) {
          const joins =
            comment.type === "Line" &&
            previous?.type === "Line" &&
            comment.loc.start.line === previous.loc.end.line + 1 &&
            ownLine(comment);
          if (joins) groups.at(-1).push(comment);
          else groups.push([comment]);
          previous = comment;

          const text = comment.value.trim();
          if (
            text.startsWith("eslint-disable") &&
            text.includes(context.id) &&
            !/\s--\s+\S/.test(text)
          ) {
            context.report({
              loc: comment.loc,
              messageId: "noReason",
              data: { id: context.id },
            });
          }
        }

        for (const group of groups) {
          const counted = group.filter((c) => !DIRECTIVE.test(c.value));
          if (counted.some((c) => LICENCE.test(c.value))) continue;
          const count = counted.reduce((sum, c) => sum + textLines(c), 0);
          if (count <= max) continue;
          context.report({
            loc: { start: counted[0].loc.start, end: counted.at(-1).loc.end },
            messageId: "tooLong",
            data: { count, max, id: context.id },
          });
        }
      },
    };
  },
};
