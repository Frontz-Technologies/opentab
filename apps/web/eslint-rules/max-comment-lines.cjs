// A comment holds at most two lines of text, each at most 120 columns wide.
// The exception is an eslint-disable-next-line with a reason, see comment-exception-reason.cjs.
const DIRECTIVE =
  /^(eslint-(disable|enable|env)\b|@ts-(ignore|expect-error|check|nocheck)\b|prettier-ignore|@vitest-environment\b|v8 ignore\b|\/\s*<reference\b)/;
const MAX_LINES = 2;
const MAX_WIDTH = 120;

const clean = (line) => line.replace(/^[\s*]+/, "").trim();

/** Text lines of one comment: no delimiters, empty lines, directives, bare tags or `@example`. */
function textLines(comment) {
  let example = false;
  return comment.value.split("\n").filter((line) => {
    const text = clean(line);
    if (text.startsWith("@")) example = text.startsWith("@example");
    return (
      !example && text !== "" && !DIRECTIVE.test(text) && !/^@\w+$/.test(text)
    );
  }).length;
}

module.exports = {
  meta: {
    type: "suggestion",
    schema: [],
    messages: {
      tooLong:
        "Comment has {{count}} lines of text, at most {{max}}. Shorten it. Only a law, race, security, tenancy or database trap may stay longer: // eslint-disable-next-line {{id}} -- <reason>",
      tooWide: "Comment line is wider than {{max}} columns. Shorten it.",
    },
  },
  create(context) {
    const source = context.sourceCode;
    const comments = source
      .getAllComments()
      .filter((c) => c.type !== "Shebang");
    // A JSX comment has only its `{` before it.
    const ownLine = (c) =>
      /^\s*\{?\s*$/.test(
        source.lines[c.loc.start.line - 1].slice(0, c.loc.start.column),
      );

    // A long URL cannot be wrapped, so it does not count towards the width.
    function checkWidth(comment) {
      const { start, end } = comment.loc;
      comment.value.split("\n").forEach((part, i) => {
        const line = start.line + i;
        const full = source.lines[line - 1];
        const width = line === end.line ? end.column : full.length;
        const urls = full.slice(0, width).match(/https?:\/\/\S+/g) ?? [];
        const length = width - urls.join("").length;
        if (length <= MAX_WIDTH || DIRECTIVE.test(clean(part))) return;
        context.report({
          loc: { line, column: 0 },
          messageId: "tooWide",
          data: { max: MAX_WIDTH },
        });
      });
    }

    return {
      Program() {
        // Comments directly below each other are one, whatever their form.
        const groups = [];
        let previous;
        for (const comment of comments) {
          checkWidth(comment);
          const joins =
            previous &&
            comment.loc.start.line <= previous.loc.end.line + 1 &&
            ownLine(comment);
          if (joins) groups.at(-1).push(comment);
          else groups.push([comment]);
          previous = comment;
        }

        for (const group of groups) {
          const counted = group.filter((c) => textLines(c) > 0);
          const count = counted.reduce((sum, c) => sum + textLines(c), 0);
          if (count <= MAX_LINES) continue;
          context.report({
            loc: { start: counted[0].loc.start, end: counted.at(-1).loc.end },
            messageId: "tooLong",
            data: { count, max: MAX_LINES, id: context.id },
          });
        }
      },
    };
  },
};
