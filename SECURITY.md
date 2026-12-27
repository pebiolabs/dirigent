# Security policy

German or English reports are both welcome.

## Supported versions

| Version | Supported |
|---------|-----------|
| 0.3.x   | yes       |
| < 0.3   | no        |

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue for security problems.

Include what you did, what you expected, what happened, the dirigent version (`package.json`) and your `isolation`/`session_benutzer` settings (never tokens or the contents of `~/.config/dirigent/env`). dirigent is maintained by one person, so answers and fixes are best effort; we will agree on a disclosure date with you.

## Threat model

dirigent starts an AI coding session (Claude Code) per ticket and lets it plan, build and open a pull request. The attackers it is designed against are:

- **the model inside the session**, which may do things nobody asked for, and
- **foreign ticket text** (issue bodies, comments) that tries to steer the session (prompt injection).

What protects you:

- **`session_benutzer` (own Linux user for the sessions, `isolation = "streng"`) is the only security boundary.** Sessions then run as a separate user without access to your HOME, your logins or the service's tokens. It is required for the GitHub Issues tracker and the default of every new setup; with YouTrack you can decline it after reading this warning: Without a session user of its own the session works with your rights: it can push and merge with your GitHub login and change files that your programs run later. Sandbox and hook prevent mistakes, not an attack. Use this only with tickets you wrote yourself, and with branch protection.
- `isolation = "docker-sperre"` and the bwrap sandbox of `isolation = "streng"` without `session_benutzer` are **accident guards, not security boundaries**: the session runs as the same user as the service and could, for example, leave a hook in your `~/.claude` that runs in your own next Claude session, or with `docker-sperre` start a process outside the sandbox with `systemd-run --user`. Existing configurations without `session_benutzer` keep working unchanged; `dirigent doctor` shows a ⚠.
- Stop zones (`stoppzonen_datei` or the table `[stoppzonen]`, `.env*`, `.claude/**`, `.github/workflows/deploy-*.yml|yaml`) are enforced by the service: with `session_benutzer` on the imported commit before every push, in both modes before a merge the service makes. dirigent's hook inside the session reports them earlier, but it is an **early warning against mistakes, not a security boundary**: a session that wants to get around it can (a script instead of a command, hooks and settings of its own). It exists only in Claude runs; planners of other providers (`codex`, `lokal`) have no hook. If the hook itself fails or takes longer than 120 s, Claude Code 2.1.295 and later blocks the call; older versions let it through (`doctor` shows a ⚠).
- Plans and stop-zone approvals are counted only from approved logins (YouTrack) or from the local dashboard (GitHub); `FREIGABE:` lines in GitHub issues never count. The dashboard marks issues whose author is not an owner or member and refuses to start an issue that changed since it was shown.
- With `session_benutzer` the session user has **no GitHub access**: it clones from a read-only mirror kept by the service and only commits. The service first takes over the reported commit as a git bundle (never running git in the session user's repository) and checks it against the stop zones of the base branch; the push then uses this imported commit, because a session controls what git shows for a SHA in its own clone (`git replace`, attributes, index flags). The service checks the stop zones again, pushes exactly this commit and opens the pull request with its own login (`gh auth login`; `gh auth setup-git` adds gh's credential helper to the service user's `~/.gitconfig`, the session user never sees it).
- With `session_benutzer` every ticket has **its own clone**, so one ticket cannot touch the git data of another. The tickets are **not** fully separated: all sessions share the session user's writable `~/.claude` (and package caches, provider folders and `isolation_pfade`), so a session can leave something there, such as a hook, that runs in the session of another ticket. A session can write everything in its clone, including `.git/config` and hooks; dirigent therefore runs git on it only as the session user inside a narrow sandbox and treats the output as data. Unpushed work is kept in the service's repository under `refs/dirigent/rettung/`.
- With `session_benutzer` a session's HOME is empty and temporary except for a fixed list: `.local`, `.nvm`, `.gitconfig`, `.config/git` and `.npmrc` read-only, `.claude`, `.claude.json`, `.cache`, `.npm`, `.local/share/pnpm`, the folders of the configured providers and your `isolation_pfade` writable. The rule: a session should not be able to write a place a process of that user takes programs or configuration from outside the sandbox (exceptions below). `isolation_pfade` is trusted operator configuration: release only narrow cache and data folders. dirigent rejects the session user's HOME, everything above it, its program, configuration, login and ticket folders and the service's folders in the area; this catches mistakes, it does not resolve symlinks and is no boundary against an attacker.
- The optional command `einrichtung` comes only from your `WORKFLOW.md`, never from the target repo; it runs as the session user in its own sandbox and only while the service is stopped. It writes permanently into a HOME from which processes outside the sandbox later take programs and configuration. It must therefore run nothing from places sessions can write (`.claude`, `.claude.json`, `.cache`, `.npm`, `.local/share/pnpm`, `.codex`, `.gemini`, `isolation_pfade`) and read nothing there as configuration, plugin, installation source or any other input. Name its sources exactly: URL with checksum, or package name with version.
- The optional command `pruefung` (a check before every handover) comes only from your `WORKFLOW.md` and runs as the session user in the session sandbox. It usually calls scripts from the ticket's clone, which the session can change, so exit 0 is a quality signal, not proof against a hostile session. If the clone is not at the imported commit, the ticket halts. If you use `testdb` with it, the service keeps the test database address in its own state (mode 0600, hidden from sessions) until the database stops.
- The service runs git in its own repository (`repo`). dirigent starts no session if that path, or a git directory its `.git` file points to, goes through a symlink, lies inside `agent_bereich` or `isolation_pfade`, or can be written by the session user (checked as that user, again at most every 5 minutes; also in `dirigent doctor`).

## What is enforced by what

Binding is only what the service or the sandbox enforces outside the session. "Hook" means early warning only.

| Promise | with a session user (`session_benutzer`) | without a session user |
|---|---|---|
| Nothing from a stop zone is pushed | **service**: checks the imported commit after taking it over and again before the push | hook only |
| dirigent merges nothing from a stop zone | **service**: checks the files of the pull request | **service**, but only for its own merge; the session could merge itself (branch protection helps) |
| The session does not push, open or merge pull requests | **sandbox and user**: no GitHub login | hook only, then branch protection |
| What is merged is the checked state | **service**: the pull request head must be the imported commit | **service** merges exactly the SHA it checked on the pull request; with auto-merge on, later pushes are checked by GitHub under your rules |
| The code reviewer (if switched on) sees the content that is merged | **service**: diff and files of the pull request head from its own repository (a read-only extract without git filters, symlinks or submodules); the verdict comes from a process of the same user as the session and can be forged | **service**: the same diff and files; reviewer, service and session share one user, so the verdict can be forged |
| With the code reviewer on, dirigent merges only a reviewed state | **service**: verdict and merge are bound to the same head SHA | **service**, but only for its own merge; the session could merge itself (branch protection helps) |
| Build only after a valid plan and, where needed, your approval | **service** controls the phases and counts only approvals of allowed logins; nothing stops a session from changing files in the plan phase | the same; with `docker-sperre` the session can also read the service's token file |
| A second opinion on the plan exists | not ensured: the service only checks the file and its marker, a session can write both itself | the same |
| Writes only in ticket folder and drop folder | **sandbox**; also writable are the login and cache folders in the session user's HOME (`~/.claude`, `~/.claude.json`, `~/.cache`, `~/.npm`, `~/.local/share/pnpm`, with a configured provider `~/.codex` and `~/.gemini`) and `isolation_pfade` | `streng`: **sandbox**; also writable are the same folders in your HOME and `isolation_pfade`, plus `~/.config/gh` and the shared `.git` (without `config` and `hooks`). `docker-sperre`: hook only |
| The hook runs in every session | only in Claude runs; the planner `lokal` has none (`codex` as planner does not work here) | only in Claude runs; the planners `codex` and `lokal` have none |
| No Docker | **sandbox**, and a user outside the `docker` group | **sandbox**; with `docker-sperre` it can be bypassed with `systemd-run --user` |
| No `ssh`, `scp`, `rsync`, `psql` | hook only; the network is open, `~/.ssh` is missing in the sandbox | hook only; with `docker-sperre` `~/.ssh` is readable |
| Tickets are separated from each other | partly: git data and folders yes (**sandbox**), the shared `~/.claude` no | no: shared `.git` and `~/.claude` |
| The session sees no tracker or GitHub tokens of the service | **user and empty environment** | filtered environment; your gh login is inside the sandbox, with `docker-sperre` `~/.config/dirigent` is readable too |

## Known limits of v0.3

- The network is open to sessions and they can read the provider logins they need (next points). A session can send both logins and repository content or ticket text away. The only remedy for a leaked login is to revoke it at the provider.
- A session can write the second opinion on its plan itself: the service checks that the file exists and carries the marker of the plan, and the marker can be computed. With `wert_auto` (no approval by you) there is then no independent opinion on the plan.
- **CI secrets:** the code of a ticket's branch (tests, build scripts) runs in your CI before you merge, even if no workflow changed. Whatever a workflow on `push` or `pull_request` gets as secrets, that code can read; the branches are in the same repository, so GitHub's protection for forks does not apply. `pull_request_target` always runs with secrets and must never check out and run the pull request's code. Keep secrets in jobs that run only after the merge, or in environments with required reviewers. `.github/**` (except `deploy-*`) is a stop zone that `FREIGABE: ci` opens; a fixed lock would not close this gap.
- Possible later hardening, not in v0.3: settings folders read-only inside the sandbox, `--setting-sources ''`, or managed settings inside the sandbox. The first two were measured with Claude Code 2.1.354: they depend on lists of known places, cost project settings or `CLAUDE.md`, and still protect only a check that `sh script.sh` gets around.
- The session user shares network and loopback with the service: it can reach local services, including the status page (`/stand.json` is readable; `/api/` needs a key the session user cannot see).
- Agent logins of the session user (Claude, optional Codex or the Antigravity login via `agy`) are reachable by the session. `dirigent installieren` creates them as that user through `sudo -n` with an empty environment (never with the service's environment or tokens); Claude Code and Codex are installed as that user, never as the service user. It has no GitHub login; an old `gh` login from earlier versions stays hidden in the sandbox and can be removed (`gh auth logout` as that user).
- Writable for sessions and read by processes of the session user outside the session sandbox (login checks, logins, reviewers): `.claude/`, `.claude.json` and, if the provider is planner, builder or reviewer, `.codex/` and `.gemini/` including their configuration, plus the package cache `.npm` (installation of Codex). Only a second user for reviews or a sandbox of its own for every provider call would close this (not in v0.3).
- Inline review comments on the GitHub pull request do not reach the session; only tracker or dashboard comments do.
- Node's compile cache (`NODE_COMPILE_CACHE`, only if you set it for the service) is not a trust boundary: Node checks length and checksum of the source, not who wrote the entry. Without `session_benutzer` dirigent gives each ticket its own cache folder instead of one shared by all sessions, and never passes it to the second opinion the service starts.
- `pruefung` and the code review are quality aids. `pruefung` runs in the session's folder: a session that wants to deceive can make it pass. The code reviewer gets the content of the commit on the pull request, but runs as the same user as the session. What binds are the stop zones on the imported commit and the binding of push and merge to that commit. Also run required checks on GitHub, and merge yourself if you allow tickets from others.
- The code review runs as the same session user. It is a second opinion, not an independent check: sessions and reviewers of all tickets share that user's tools, logins and `~/.gitconfig`.
- Without a separate session user the service and all sessions still share one repository: a session can write its git data (except `config` and `hooks` with `isolation = "streng"`), and the service runs git on it outside the sandbox.
- Self-update (off by default): an error that only shows when the service starts after an update is not rolled back automatically.
- `init` writes `merge = "selbst"` (you merge) unless you choose otherwise. Without the `merge` key, pull requests merge via GitHub auto-merge after the required checks pass. Use branch protection on your default branch; production deploys stay manual.
- Without branch protection GitHub's auto-merge merges at once, unchecked. Set `merge = "selbst"` (you merge) or `merge = "dirigent"` (dirigent merges the checked head SHA only after all checks are green); `doctor` warns on `merge = "github"` (the default) when the base branch is unprotected. Branch protection stays recommended in both modes: dirigent's own check is no substitute for required checks enforced by GitHub.

More details, in German only: [docs/referenz.de.md](docs/referenz.de.md), sections [Eigener Benutzer (session_benutzer)](docs/referenz.de.md#eigener-benutzer-session_benutzer), [Docker-Sperre](docs/referenz.de.md#docker-sperre) and [Grenzen](docs/referenz.de.md#grenzen).
