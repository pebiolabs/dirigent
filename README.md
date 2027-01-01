# dirigent

English | [Deutsch](README.de.md)

dirigent takes tickets from your tracker and runs one Claude Code session per ticket. The session writes a plan, gets a second opinion on it, builds the change, and the result is a pull request on GitHub.

It is made for solo developers with a Claude subscription who work on Linux. Tickets come from GitHub Issues or from YouTrack; both are supported equally. dirigent runs as a service on your own machine and has a local status page. Setup, status page and ticket comments are available in English and German. Log messages and some errors are German only.

![Status page of the demo: one plan waits for approval, a second session is building, below today's tokens and cost](docs/status-page.en.png)

## How a ticket runs

1. **Plan.** A session reads the ticket and the code and writes a plan.
2. **Second opinion.** A second model reviews the plan. The default is Claude with a different model. Codex, agy (Antigravity) or a local model are possible too.
3. **Your approval.** In `plan` mode the ticket stops here until you approve. In `auto` mode it goes on by itself, unless the plan touches a protected file (stop zone, for example `.env*`, `.claude/**` or `.github/**`) or the reviewer could not read any code.
4. **Build.** The session implements the plan, runs tests and commits.
5. **Pull request.** The branch is pushed and the PR opened. If you set `pruefung`, dirigent runs your check command first (only with a session user).
6. **Review.** Once CI is green, a separate model can review the PR, if you like with checklists per area of your project ([reference](docs/referenz.de.md#code-prüfer-am-pr), in German). This is optional and off after setup. Switch it on under "Code reviewer" in the status page settings.
7. **Merge.** Who merges is [your choice](#who-merges), and the default is you.

Red CI and merge conflicts send the ticket back to the session, at most three times by default.

## What you need

- Linux with systemd, Node 22.18 or newer and `pnpm`. The commands below are for Debian and Ubuntu.
- A Claude subscription that includes Claude Code.
- A GitHub account and a repo with at least one commit. The code must be on GitHub even if your tickets are in YouTrack.
- `sudo` once during setup, to create a separate Linux user for the sessions.
- Enough free memory. By default no session starts with less than 8 GB of free RAM. Setup lowers this value on machines with less than 13 GB.

## Costs and risks

Read this before you install.

**It uses up your Claude limit.** The sessions run with your Claude login. Each ticket needs at least one planning run, one review and one build run, and by default two sessions may run at once. At 80 % of a reported limit dirigent goes down to one Claude session, at 92 % it starts no new ones. Sessions that are already running continue. If you pick Codex or agy as a reviewer, that account is used too. Pushes and PRs also start your CI.

**An AI runs commands on your machine.** How much it can reach depends on one setting:

- **With a session user** (`session_benutzer`, the default, required for GitHub Issues): sessions run as a separate Linux user without access to your home folder or your GitHub login. They only commit. dirigent checks the commit against the stop zones, pushes it and opens the PR.
- **Without a session user** (possible with YouTrack only): the session works with your rights. It can push and merge with your GitHub login and change files that your programs run later. Sandbox and hook prevent mistakes, not an attack. Use this only with tickets you wrote yourself, and with branch protection.

**What stays open even with a session user:**

- Sessions have network access and can read the Claude login they use. They could send away that login, your code or ticket text.
- Tickets are not fully separated: all sessions share one `~/.claude`.
- Second opinion and code reviewer are quality aids, not a security boundary: they run as the same Linux user as the sessions. A hostile session could forge them.
- Code from the ticket's branch runs in your CI before you merge. It can read every secret your workflows get on `push` or `pull_request`.
- With GitHub Issues, plans and messages are posted as comments on the issue. In a public repo everyone can read them.

Ticket text can try to steer the session. Read an issue before you start it, above all if someone else wrote it. [SECURITY.md](SECURITY.md) lists what is enforced by what.

## Installation in 5 steps

One command in a terminal, as a normal user:

```sh
curl -fsSL https://raw.githubusercontent.com/pebiolabs/dirigent/main/bin/install.sh | bash
```

If the terminal says "curl: command not found", run `sudo apt install curl` first.

The script gets what is missing (packages, Node, pnpm), clones dirigent to `~/dirigent` and starts the guided installer there. Before it installs packages, Node or pnpm, or changes the permissions of your home folder, it shows the command, says why, and asks. It overwrites nothing. If you stop, run it again; it continues there. It installs packages only on Debian and Ubuntu, elsewhere it tells you their names.

If you want to read it first:

```sh
curl -fsSLo install.sh https://raw.githubusercontent.com/pebiolabs/dirigent/main/bin/install.sh
less install.sh
bash install.sh
```

Or by hand. Open a new terminal between the two blocks, otherwise the shell does not know `nvm` yet.

```sh
sudo apt update && sudo apt install git curl gh bubblewrap acl
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
```

```sh
nvm install 24 && npm install -g --allow-scripts=pnpm pnpm
chmod 0750 ~    # close your home folder to other users
git clone https://github.com/pebiolabs/dirigent.git dirigent && cd dirigent
node src/main.ts installieren --sprache en
```

Either way, these five steps follow. The installer asks before logins, installations for the session user and everything with `sudo`, and shows the command. If a step stays open, fix it and run the installer again; it continues there. Claude can explain the steps while you run them: `claude --plugin-dir ./plugin`, then `/dirigent:dirigent-einrichten`.

1. **Requirements.** Checks all programs and names the command for each missing one. Then it creates the command `dirigent`, the systemd service, a token file without a token and a start icon in the application menu. If AppArmor blocks the sandbox (Ubuntu 23.10 and later), it offers to load the profile that allows it.
2. **GitHub login.** Runs `gh auth login`. You enter the code shown at github.com/login/device.
3. **Target project.** Asks for the tracker, the repo dirigent should work on, and who reviews the plans. With GitHub Issues it lists your most recently changed repos; type the number or `owner/name`. Enter accepts a suggestion. At first you merge finished PRs yourself; you change that later on the status page.
4. **Session user.** Creates the Linux user (`dirigent-agent`), installs Claude Code for it and guides you through its Claude login. If you chose Codex or agy as a reviewer, it does the same for them.
5. **Check and start.** Runs `dirigent doctor` and offers to start the service when nothing is red.

If the shell does not find `dirigent` afterwards, log out and in again.

## Your first issue with GitHub

1. Run `dirigent schluessel-link` and open the link it prints in your default browser. It unlocks the buttons on the status page there. From then on the start icon "dirigent" in the application menu is enough. On a remote server, first run `ssh -L 8741:127.0.0.1:8741 <server>` on your own machine.
2. Create a small issue on GitHub. Say what should change and how you can tell it is done.
3. On the status page the issue appears under "New in GitHub" within about a minute. Click **Start with plan**. Title and text are fixed at this moment; later edits on GitHub have no effect.
4. When the ticket is "Blocked", read the plan. Click **Approve and build**. If something should be different, click **Ask for a change**, write it down and click **Request a new plan**.
5. dirigent builds, pushes the branch `agent/GH-<number>` and opens the PR. The ticket is now "In Review".
6. Review the PR and merge it on GitHub. Within a few minutes dirigent sets the ticket to "Done" and closes the issue.

Approvals count only on the status page. A comment on GitHub never approves anything, and the session does not see review comments on the PR.

## The same with YouTrack

1. The project needs a single-value field `Agent` with the values `plan` and `auto`, and the states Ready, In Progress, In Review, Blocked, Done and Canceled. Other names can be set in `WORKFLOW.md`.
2. Create a permanent token, best for a separate YouTrack account. The login of that account must be listed under `bot_logins` in `WORKFLOW.md` (preset: `dirigent`). `dirigent doctor` checks this.
3. Put the line `YOUTRACK_TOKEN=…` into `~/.config/dirigent/env`, then check and start:

   ```sh
   ( set -a; . ~/.config/dirigent/env; set +a; dirigent doctor )
   systemctl --user enable --now dirigent
   ```

4. Set `Agent` to `plan` and the state to Ready. When the ticket is Blocked, answer `ok` in a comment and set it back to Ready. Any other answer goes to the session as a change request.

Approvals count only from the logins in `freigabe_logins`. Buttons inside YouTrack are optional, see `bin/setup-youtrack.sh`.

## Where dirigent stops and asks you

Every ticket takes the same path. At four points you decide whether dirigent stops. The status page shows them under "Where it stops", with what is in effect now.

1. **Plan before the build.** In `plan` mode the session builds only after you approve the plan. In `auto` mode it builds without asking, unless the plan touches a protected area or the reviewer could not read any code. You choose the mode for each ticket.
2. **Protected areas.** If the session wants to change something there, the ticket stops and asks you, in `auto` mode too. `.env*`, `.claude/**` and workflows named `deploy-*.yml` or `deploy-*.yaml` always stay locked; only `.env.example` opens with `APPROVAL: env`. The rest of `.github/**`, other workflows included, needs `APPROVAL: ci`. On the status page this is one click, in YouTrack one line in the comment. Add your own areas on the status page (table `[stoppzonen]`, session user only) or with `stoppzonen_datei`, see the [reference](docs/referenz.de.md#grenzen) (in German).
3. **Merge.** By you or on its own, see [Who merges](#who-merges). Default: you.
4. **After the merge.** A ticket is done with the merge, or only once the deploy after it is green, see the [reference](docs/referenz.de.md#nach-dem-merge-deploy) (in German). Default: done with the merge.

## Watcher

The watcher is optional: a [scheduled task in Claude Code](https://code.claude.com/docs/en/routines) that regularly reads which plans are waiting for you. It compares them, names contradictions and open manual steps, and gives you a recommendation for each ticket. You still approve everything yourself.

1. Run `dirigent waechter` and copy the text.
2. Open [claude.ai/code/routines](https://claude.ai/code/routines), create a new task in the cloud and paste the text as its instructions. Select your target repo and a schedule, for example weekdays at 8:07.
3. Remove all connectors it does not need. By default all of them are included, and each can only be switched on or off as a whole. With GitHub Issues it needs none, with YouTrack only the one for YouTrack.
4. Start it once with "Run now". The answer is in the run under "History".

Good to know:

- That it writes nothing is a rule in its text, not a technical lock. It runs with your GitHub access and could use it to push, comment and merge. Branch protection helps here too, as long as your access may not bypass it.
- **YouTrack:** connect the connector with a separate YouTrack account that can only read and is listed neither in `freigabe_logins` nor in `bot_logins`. A comment from an account in `freigabe_logins` can approve a plan, open protected areas or delete an approval.
- With GitHub Issues it does not see your answers on the status page. A plan it calls waiting may already be approved.
- The text with the name of your repo or YouTrack project is stored at Anthropic, and every run uses your Claude limit. More in the [reference](docs/referenz.de.md#wächter) (in German).

## Who merges

After setup you merge yourself. You can change it on the status page under "Where it stops".

| `merge` | Who merges | Good to know |
|---|---|---|
| `"selbst"` | You, on GitHub | Default for new setups. dirigent waits without a time limit. |
| `"dirigent"` | dirigent, once all checks are green | Needs CI on `pull_request`. Without any checks the ticket stops after about 10 minutes. |
| `"github"` | GitHub auto-merge | Safe only with branch protection and required checks. Without them GitHub merges at once. Also applies if the line is missing. Does not work together with the code reviewer. |

## Try it without a tracker

The demo needs no GitHub and no YouTrack, only Node, `pnpm`, `git` and `bwrap`. Run it in the dirigent folder. It creates a small example project with two tickets.

```sh
pnpm install
node src/main.ts demo --sprache en --trocken    # without a model, uses no limit
```

Its status page is at http://127.0.0.1:8742/. Approve the waiting plan with `node src/main.ts demo ok DEMO-1`. Without `--trocken` the demo uses your own Claude login and your limit. It ends before the PR. Stop it with Ctrl+C and delete `~/.local/state/dirigent-demo`.

## Troubleshooting

Always start with `dirigent doctor`. It changes nothing in your setup. `✗` must be fixed and usually comes with the next command. `⚠` and `–` are hints.

- **`bwrap` fails with "Permission denied"** (Ubuntu 23.10 and later): AppArmor blocks the sandbox. The installer offers to fix this in step 1. To do it by hand, load the profile for bwrap, then run doctor again:

  ```sh
  sudo apt update && sudo apt install apparmor-profiles && sudo cp /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/ && sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict
  ```

- **Setup says your home folder is open:** run `chmod 0750 ~`, or the `setfacl` command it prints.
- **A program is missing during the build:** the session user has its own PATH and home folder. Node, npm and pnpm are provided, `yarn` is not. Install other tools with `einrichtung`.
- **Nothing starts:** the status page names the reason, for example too little RAM, a reached limit or a mistake in `WORKFLOW.md`. If a ticket is "Blocked", its last `[dirigent]` comment says why.

## Daily use

```sh
systemctl --user start dirigent       # start
systemctl --user stop dirigent        # stop, also ends running sessions
journalctl --user -u dirigent -f      # log
systemctl --user kill --kill-whom=main -s SIGUSR2 dirigent   # gentle restart: lets sessions finish first
```

Open the status page with the start icon "dirigent" in the application menu or with `dirigent oeffnen`. Its address is http://127.0.0.1:8741/ unless you chose another port. Settings are in `WORKFLOW.md` in the dirigent folder. Most of them apply without a restart. "Connections" shows whether GitHub, Claude, Codex and agy are logged in and logs in what is missing with a click ([reference](docs/referenz.de.md#status-seite), in German).

## Updating

```sh
dirigent update --pruefen    # only look
dirigent update --drain      # check the new version, let sessions finish, update, restart
```

If the service is stopped, use `dirigent update`. Automatic updates are off. An error that shows only when the new version starts is not rolled back. After moving Node to another version, run `dirigent installieren --force`.

The status page shows new versions of Claude Code, Codex and agy. Under "Connections" you apply them with a click and undo them with a click; dirigent waits until no session is running ([reference](docs/referenz.de.md#ki-programme-aktualisieren), in German).

## Limits of v0.3

- One target repo per machine and user.
- The build always uses Claude Code. Pull requests exist only on GitHub, and when dirigent or GitHub auto-merge merges, it is a squash merge.
- Git submodules are not supported: dirigent does not check them out for the sessions.
- The status page lists only the first 100 open issues. Comments and closing an issue are sent to GitHub once. If that fails, dirigent does not retry it.
- The full reference exists only in German: [docs/referenz.de.md](docs/referenz.de.md). The settings are explained in English in [WORKFLOW.example.en.md](WORKFLOW.example.en.md).

## Uninstall

Finish or cancel open tickets first. Then, in the dirigent folder:

```sh
systemctl --user disable --now dirigent
sudo bin/setup-benutzer.sh dirigent-agent --weg --sprache en &&
  sudo rm -rf -- /var/lib/dirigent
rm ~/.local/bin/dirigent ~/.config/systemd/user/dirigent.service
rm -f ~/.local/share/applications/dirigent.desktop ~/.local/share/icons/hicolor/scalable/apps/dirigent.svg
rm -r ~/.config/dirigent
systemctl --user daemon-reload
```

- Line 2 checks and removes the session user, its home folder and the sudo rule. Its ticket folders and logins are gone then, including work that was never pushed. If it stops with a message, line 3 does not run: read the message first. Use your own name if you chose another one. If you set `agent_bereich`, add `--bereich <path>` and adjust line 3. Skip both lines if you have no session user.
- Then delete the folder named under `worktrees` in `WORKFLOW.md` (suggested: `<repo>-worktrees`). Without a session user it holds the work of your tickets, so look inside first and run `git worktree prune` in the repo afterwards.
- Delete the dirigent folder last, it holds your `WORKFLOW.md`. Left over, if you used them: `~/.local/state/dirigent` (reviewer logins without a session user), `~/.local/state/dirigent-demo`, the empty folder `/var/lib/dirigent-setup`, linger (`loginctl disable-linger`), your `gh` login, the AppArmor profile, Node through nvm (`~/.nvm`, plus the nvm lines in `~/.bashrc`), pnpm and the apt packages, `agent/…` branches on GitHub, and rescued work in your repo (`git for-each-ref refs/dirigent refs/tags/rettung`).

## German names

Commands and settings have German names. The most important ones:

| Name | Meaning |
|---|---|
| `installieren` | install, guided setup |
| `oeffnen` | open the status page in the browser, same as the start icon |
| `schluessel-link` | link with the key for the status page |
| `waechter` | watcher: text for a scheduled Claude task that checks waiting plans |
| `pruefer-login` | log in a reviewer (only without a session user) |
| `anmelden` | renew an expired login in a terminal |
| `einrichtung` | command that installs more tools for the session user; also the setting for it |
| `session_benutzer` | the Linux user the sessions run as |
| `pruefung` | your check command before the push, for example `npm test` (only with a session user) |
| `aufbau` | command that installs dependencies before the build |
| `[stoppzonen]` or `stoppzonen_datei` | areas a session must not change without approval: as a table here or in a file in the target repo |

`session_benutzer` used to be called `als_benutzer`. The old name still works.

## Help, contributing, license

Questions and bugs: open an issue, in English or German. Security problems: please report them privately, see [SECURITY.md](SECURITY.md). To contribute, read [CONTRIBUTING.md](CONTRIBUTING.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md). License: MIT.
