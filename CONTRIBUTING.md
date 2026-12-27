# Contributing to dirigent

Thanks for helping. German contributions are welcome: issues, pull requests and comments may be written in German or English. The code, its identifiers and the reference are mostly German; keep new code consistent with the file you change.

## Before you start

- Security problems: do not open an issue, see [SECURITY.md](SECURITY.md).
- Larger changes: open an issue first and describe the problem, so we can agree on the approach before you write code.
- dirigent runs AI sessions with real rights on a real machine. Changes to the sandbox (`isolation`, bwrap), `session_benutzer`, stop zones or approvals need a test that shows the protection still holds.

## Development setup

Requirements: Linux, Node 22.18 or newer, pnpm (CI uses 12.18.0, set in `pnpm/action-setup` in `.github/workflows/ci.yml`; e.g. via `corepack enable pnpm`), git, and `bwrap` (bubblewrap) for the sandbox tests.

```
pnpm install --frozen-lockfile
pnpm check        # TypeScript, no emit
pnpm test         # node --test, about two minutes
pnpm lint:sh      # shellcheck for bin/*.sh (needs shellcheck)
```

Tests that need `bwrap`, ACL support, a user systemd or a second Linux user skip locally with a reason when those are missing. In CI they are mandatory (`DIRIGENT_CI=1`, `DIRIGENT_CI_INTEGRATION=1`, see `test/brauche.ts`); a new skip reason must be added to `.github/skip-erlaubt.txt` with a justification in the pull request.

Try a change end to end without a tracker or GitHub: `node src/main.ts demo --trocken` (see [Try it without a tracker](README.md#try-it-without-a-tracker)).

## Rules for changes

- Smallest diff that solves the cause; reuse existing patterns; no new dependency without a strong reason (dirigent has one runtime dependency).
- Every behaviour change comes with a test. New integrations (CLI, tracker, provider) are run once against the real program, not only against a fake.
- User-facing texts exist in German and English (`src/texte.ts`, doctor, installer, status page); update both, and `README.md`, `README.de.md` and `docs/referenz.de.md` where they describe it. `src/doku.test.ts` checks links and section names.
- No personal names, paths, ticket IDs, logins, hostnames or strings that look like keys in code, tests, fixtures or templates.
- Do not commit `WORKFLOW.md`, `.env*` or any token.
- CI must be green (`ci-ok`): tests on Node 22.18, 22 and 24, lint (shellcheck, actionlint, zizmor), integration and, in the private source repository, the export check.

## Pull requests

Describe what changes and why, how you tested it, and whether existing installations are affected (configuration, service restart, stop zones). Keep one topic per pull request.

By contributing you agree that your contribution is licensed under the MIT license of this project.
