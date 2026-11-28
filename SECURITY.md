# Security policy

## Reporting a vulnerability

Please do not open a public issue for security problems.

Report it privately through GitHub: go to the repository's **Security** tab and
choose **Report a vulnerability**. Include the affected version or commit, the
steps to reproduce, and the impact you expect.

We aim to acknowledge reports within 3 working days and to agree on a fix and
disclosure timeline with you after triage.

## Supported versions

Only the latest release on `main` receives security fixes.

## What we run

Every pull request runs a secret scan (gitleaks), a production dependency
audit (`pnpm audit`) and CodeQL. Dependabot opens weekly update PRs.
