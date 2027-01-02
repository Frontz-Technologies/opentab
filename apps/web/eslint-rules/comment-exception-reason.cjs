// A rule of its own, so that switching off the comment rule does not hide it.
// Accepted is only: eslint-disable-next-line <rule> -- <reason>
const DISABLE =
  /^eslint(?:-disable(?:-next-line|-line)?|-enable)?(?=\s|$)([\s\S]*)/;

module.exports = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      refused:
        "Switch a comment rule off only with: // eslint-disable-next-line <rule> -- <reason>",
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const text = comment.value.trim();
          const match = DISABLE.exec(text);
          if (!match) continue;
          const [rules, ...reason] = match[1].split(/\s--(?:\s|$)/);
          const nextLine = text.startsWith("eslint-disable-next-line");
          // A bare next-line directive hides every rule, the comment rule too.
          if (rules.trim() && !rules.includes("opentab-comments/")) continue;
          if (!rules.trim() && !nextLine) continue;
          if (nextLine && rules.trim() && reason.join("").trim()) continue;
          context.report({ loc: comment.loc, messageId: "refused" });
        }
      },
    };
  },
};
