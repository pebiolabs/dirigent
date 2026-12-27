import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { arbeitsbaum, geaendert, pruefe } from './hook.ts';
import { zonenAus } from './stoppzonen.ts';

const CHEF = readFileSync(fileURLToPath(new URL('../test/chef.toml', import.meta.url)), 'utf8');
const zonen = zonenAus(CHEF, 'ops/chef.toml');
const wurzel = mkdtempSync(join(tmpdir(), 'dirigent-hook-'));
const worktree = join(wurzel, 'PROJ-1');
const ablage = join(wurzel, 'PROJ-1.ablage');
mkdirSync(worktree);
mkdirSync(ablage);

const u = (geaendert: string[] = [], freigaben: string[] = [], lokal: string[] = []) => ({ ticket: 'PROJ-1', worktree, ablage, freigaben, workflows: ['security-scan.yml'], zonen, geaendert: () => geaendert, lokal: () => lokal });
const schreib = (file_path: string) => ({ tool_name: 'Write', tool_input: { file_path } });
const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } });

test('Edit/Write: Stoppzone, frei, außerhalb, Ablage, Symlink', () => {
  const t = pruefe(schreib(join(worktree, 'packages/db/src/schema/users.ts')), u());
  assert.match(t ?? '', /Bereich db/);
  assert.ok(t?.endsWith(`Schreibe ${ablage}/ergebnis.json mit {"ergebnis":"blocked","text":"<deine Frage an den Betreiber, mit Bereich und Grund>"} und höre auf.`));
  assert.equal(pruefe(schreib(join(worktree, 'apps/web/src/hooks.server.ts')), u()), null);
  assert.equal(pruefe(schreib(join(worktree, 'apps/web/src/lib/stores/consent.svelte.ts')), u([], ['dsgvo'])), null);
  assert.match(pruefe(schreib('/etc/passwd'), u()) ?? '', /außerhalb/);
  assert.match(pruefe(schreib(join(wurzel, 'PROJ-1x/a')), u()) ?? '', /außerhalb/);
  assert.equal(pruefe(schreib(join(ablage, '1-plan.md')), u()), null);
  assert.match(pruefe(schreib('relativ/a.ts'), u()) ?? '', /ohne absoluten Pfad/);
  assert.match(pruefe({ tool_name: 'NotebookEdit', tool_input: { notebook_path: join(worktree, '.env') } }, u()) ?? '', /Bereich env/);
  symlinkSync('/tmp', join(worktree, 'raus'));
  assert.match(pruefe(schreib(join(worktree, 'raus/x.ts')), u()) ?? '', /außerhalb/);
  assert.equal(pruefe({ tool_name: 'Read', tool_input: { file_path: '/etc/passwd' } }, u()), null);
});

test('Bash: Sperrliste', () => {
  for (const c of ['ssh root@x', 'ls; ssh x', 'echo $(ssh x)', 'env A=1 ssh x', 'sudo docker ps', 'cat a | xargs rsync', 'x\npsql -c 1', '/usr/bin/scp a b', 'xargs -n1 ssh', 'sudo -u x docker ps', '"ssh" x']) {
    assert.match(pruefe(bash(c), u()) ?? '', /bash-sperre/, c);
  }
  // Gesperrt ist nur das Ausführen: Muster in Argumenten und Anführungszeichen gehen durch .
  for (const c of ['echo ssh', 'echo "a; ssh x"', 'grep -rn "docker build" .github/', 'gh run view 1 --log | grep -E "buildx|docker run"', 'rg docker docs/', 'echo docker', "sed -n '/docker/p' a", 'ls 2>&1 | grep psql', 'cat <<< "x; scp"']) {
    assert.equal(pruefe(bash(c), u()), null, c);
  }
  for (const c of ['docker ps', 'sudo docker run x', 'ls && docker build .', 'FOO=1 docker compose up', 'bash -c "docker ps"', '$(docker ps)', 'xargs docker rm', 'eval "docker ps"', 'sudo bash -c "docker ps"', 'timeout 5 docker ps', 'nice -n 5 ssh x', 'if true; then docker ps; fi', '{ docker ps; }', '>x docker ps', 'cat <(docker ps)', 'echo `docker ps`', 'sh -lc \'ls; rsync a b\'', 'd\\\nocker ps']) {
    assert.match(pruefe(bash(c), u()) ?? '', /bash-sperre/, c);
  }
  // Nicht sicher zerlegbar → strenge Prüfung wie bisher: $( in "…" und unbalancierte Quotes sperren, Variable als Befehlsname nicht (heute auch nicht).
  for (const c of ['echo "$(docker ps)"', 'echo "a; docker ps', "grep 'a; docker x"]) assert.match(pruefe(bash(c), u()) ?? '', /bash-sperre/, c);
  assert.equal(pruefe(bash('$D ps'), u()), null);
  // Kommentar mit Quote oder Backslash: Rohtext. Hinter einem Heredoc geht die Prüfung weiter.
  for (const c of ["gh pr create --body x # --body '\ngh pr merge 5\n# '", 'gh pr create --title x # --body \\\ngh pr merge 5', "gh pr create --body x <<E\ngh pr create --body '\nE\ngh pr merge 5\n: '", 'gh pr create --body x\r#; gh pr merge 5', 'echo ${x:- #}; gh pr merge 5']) {
    assert.match(pruefe(bash(c), u()) ?? '', /merge-deploy/, c);
  }
  // Markdown-Überschriften im PR-Text stören nicht, auch nicht mit maskierten Backticks.
  assert.equal(pruefe(bash('gh pr create --body "## Problem\ngh workflow run x\n\n## Tests\ngrün" # fertig'), u()), null);
  assert.equal(pruefe(bash('gh pr create --body "x\n## \\`gh workflow run x\\`"'), u()), null);
  for (const c of ['gh pr merge 5', 'gh workflow run deploy', 'gh api repos/x/pulls/5/merge -X PUT', 'gh api repos/x/dispatches']) {
    assert.match(pruefe(bash(c), u()) ?? '', /merge-deploy/, c);
  }
  assert.equal(pruefe(bash('gh pr view 5'), u()), null);
  // Eine Anleitung im Text sperrt nicht: Argumente sind kein ausgeführter Befehl.
  for (const c of ['gh pr create --base main --title "x [PROJ-1]" --body "Von Hand: \\`gh workflow run apply.yml --ref main\\`, dann gh pr merge 5"', "gh pr create --body 'gh api repos/x/pulls/5/merge' -t 'gh workflow run x'", 'gh pr comment 5 -b "gh pr merge 5"', 'gh pr create --body="gh workflow run x" --title=merge', '/usr/bin/gh pr create --body "gh workflow run x" > /tmp/pr.txt', 'cd x && gh pr create --body "gh workflow run x"', 'env A=1 gh pr create --body "gh workflow run x"', 'bash -c "gh pr create --body \'gh workflow run x\'"', 'gh issue comment 5 --body "gh pr merge 5"', 'gh pr edit 5 --body "gh workflow run x"', "gh pr create --body 'Preis 5$, dann gh pr merge 5'"]) {
    assert.equal(pruefe(bash(c), u()), null, c);
  }
  // Was ausgeführt wird, bleibt gesperrt: zweiter Befehl, Alias, Variable, Substitution im Text, Umleitung an eine Shell.
  for (const c of ['gh pr create --body "x"; gh pr merge 5', 'gh pr create --body x && gh workflow run deploy.yml', 'gh pr create --body x | xargs gh pr merge', "gh alias set --shell deploy 'gh workflow run x.yml'; gh deploy", 'e=repos/x/pulls/5/merge; gh api "$e" -X PUT', 'gh pr create --body "$(gh workflow run x)"', 'gh pr create --body "`gh pr merge 5`"', 'gh pr create --body $(gh workflow run x)', "bash <<< 'gh pr merge 5'", "gh pr create --body x; sh <<< 'gh workflow run deploy.yml'", "gh pr create --body x > >(gh pr merge 5)", '/usr/bin/gh pr merge 5', 'gh pr create --body x\ngh api repos/x/dispatches', 's=; gh pr comment 5 --body "merge"; gh api "repos/o/r/pulls/5/mer${s}ge" -X PUT', 's=; gh api "repos/o/r/pulls/5/mer${s}ge" -X PUT >merge', 'unset c; gh pr create --title x --body "${c:=gh pr merge 5}"; $c', 'gh pr create --body=${c:=gh workflow run x}; $c']) {
    assert.match(pruefe(bash(c), u()) ?? '', /merge-deploy/, c);
  }
  // FREIGABE: merge-deploy öffnet nur `gh workflow run security-scan.yml` als eigenen Aufruf, nie deploy, nie Merge.
  for (const c of ['gh workflow run test.yml', 'gh workflow run bunny-purge.yml', 'gh workflow run apply-migration-staging.yml', 'gh workflow run build-images.yml', 'gh workflow run Security-Scan.yml']) {
    assert.match(pruefe(bash(c), u([], ['merge-deploy'])) ?? '', /merge-deploy/, c);
  }
  const mf = u([], ['merge-deploy']);
  assert.equal(pruefe(bash('gh workflow run security-scan.yml'), mf), null);
  // Ein freigebbarer Workflow mit Endung .yaml geht genauso.
  assert.equal(pruefe(bash('gh workflow run nightly.yaml'), { ...mf, workflows: ['nightly.yaml'] }), null);
  // Die Liste kommt aus WORKFLOW.md (freigebbare_workflows); ohne Eintrag öffnet merge-deploy nichts.
  assert.match(pruefe(bash('gh workflow run security-scan.yml'), { ...mf, workflows: [] }) ?? '', /merge-deploy/);
  assert.match(pruefe(bash('gh workflow run security-scan.yml'), u([], ['jobs'])) ?? '', /merge-deploy/);
  for (const c of ['gh workflow run deploy-prod.yml', 'gh workflow run Deploy-Prod.yaml', 'gh workflow run pre-deploy.yml', 'gh workflow run 12345', 'gh workflow run "Deploy Prod"', 'gh workflow run security-scan.yml && gh pr merge 5', 'gh workflow run security-scan.yml\ngh workflow run deploy-prod.yml', 'gh workflow run security-scan.yml -f x=1', 'gh workflow enable security-scan.yml', 'gh pr merge 5', 'gh api repos/x/pulls/5/merge -X PUT', 'gh api repos/x/dispatches']) {
    assert.match(pruefe(bash(c), mf) ?? '', /merge-deploy/, c);
  }
});

test('Bash: Text in Heredocs, Argumenten und Kommentaren sperrt nicht, ausgeführte Befehle darin schon', () => {
  const frei = (c: string, um = u()) => assert.equal(pruefe(bash(c), um), null, c);
  const zu = (c: string, bereich: string) => assert.match(pruefe(bash(c), u()) ?? '', new RegExp(`Bereich ${bereich}`), c);
  for (const c of [
    // Python- und Test-Datei per Heredoc, „docker“ in Backticks im Kommentar, danach echte Befehle.
    "python3 - <<'E'\ns = '''a'''\nprint(\"it's\")\nE\ncat > a.test.ts <<'E'\n/** Der Runner baut mit dem `docker`-Driver, don't cache. */\nE\ncd apps/api && pnpm exec vitest run a 2>&1 | tail -15",
    "cat > a.md <<'E'\ndocker ps\nE", "cat > a.md <<'E'\ngh workflow run x.yml\nE", 'cat > a.md <<"E"\n$(docker ps)\nE', 'cat > a.md <<\\E\n`docker ps`\nE', 'cat > a.md <<E\ndocker ps\nE', "cat <<-'E' > a.md\n\tdocker ps\n\tE\nls",
    "cat <<'A' <<'B'\ndocker ps\nA\ngh pr merge 5\nB\nls",
    "gh pr create --title x --body \"$(cat <<'EOF'\nVon Hand: gh workflow run x.yml, don't (a\ndocker ps)\nEOF\n)\"",
    'gh pr create --title x --body-file pr.md', 'grep -rn "gh workflow run" docs/', 'git commit -m "docs: gh workflow run erklärt"', "git commit -m \"$(cat <<'EOF'\ngh pr merge 5\nEOF\n)\"",
    'echo "$(date) docker ps"', 'ls # docker ps; gh pr merge 5', 'echo "$((1 + 2)) docker"', 'x="${y:-a b}"; grep "a|docker" x', "IFS=$'\\n'; grep 'docker' x", "gh alias set co 'pr checkout'",
  ]) frei(c);
  for (const c of [
    "bash <<'E'\ndocker ps\nE", "cat <<'E' | sh\ndocker ps\nE", "cat <<'E' > a; bash a\ndocker ps\nE", "sudo -u x bash <<'E'\ndocker ps\nE", ". /dev/stdin <<'E'\ndocker ps\nE", "xargs -I{} sh -c {} <<'E'\ndocker ps\nE", "bash <<'E'\ntimeout 5 docker ps\nE",
    'cat <<E\n$(docker ps)\nE', 'cat <<E\n$(timeout 5 docker ps)\nE', 'cat <<E\n`docker ps`\nE', "cat <<'E' > a; docker ps\nx\nE", "cat <<'E' > a\nx\nE\ndocker ps", "cat <<'E' > a\ndocker ps", "cat <<'E' > a\nx\n E\ndocker ps",
    'cat <<E\nx\\\nE\ndocker ps\nE', 'echo $((1<<2))\ndocker ps\n2', 'echo "$((1<<2))"\ndocker ps\n2', "a[1<<2]=3\ndocker ps\n2]=3",
    'echo "$(docker ps)"', 'echo "$(bash -c "docker ps")"', 'echo "$(case x in x) docker ps;; esac)"', 'echo "$(ls) x"; docker ps', "echo $'a\\'' ; docker ps #'", 'echo ${x:- #}; docker ps', 'echo `# x`; docker ps', "echo `echo 'a`; docker ps #'", 'echo ${x:-$(docker ps)}',
    '$x; bash -c "timeout 5 docker ps"', '> a 2>b docker ps\n"',
  ]) zu(c, 'bash-sperre');
  for (const c of ["echo \"<<'E'\"\ngh pr merge 5\nE", 'gh pr create --body "$(gh workflow run x)"', "gh pr create --body \"$(cat <<'E'\nx\nE\ngh pr merge 5)\"", "bash <<'E'\ngh pr merge 5\nE", "cat <<'E' | sh\ngh workflow run x\nE", 'gh -R o/r pr merge 5', 'gh pr -R o/r merge 5', 'timeout 5 gh pr merge 5', 'bash -c "cd a && gh pr merge 5"', "cat <<< 'gh pr merge 5' | bash", 'gh "workflow" run x', 'gh api user; gh workflow run x']) zu(c, 'merge-deploy');
  // Nicht sicher zerlegbar (` in "…"): die Rohprüfung findet auch verschachtelte Befehle, für beide Sperren.
  for (const [vor, nach] of [['bash -c "', '"'], ['timeout 5 ', ''], ['if ', '; then :; fi'], ['sudo -u x bash -c "', '"'], ['eval "', '"']]) {
    zu(`echo "\`date\`"; ${vor}docker ps${nach}`, 'bash-sperre');
    zu(`echo "\`date\`"; ${vor}psql -c 1${nach}`, 'bash-sperre');
    zu(`echo "\`date\`"; ${vor}gh pr merge 5${nach}`, 'merge-deploy');
  }
  // ohnePush: gh im Heredoc-Text ist frei, an eine Shell nicht.
  const ohnePush = { ...u(), ohnePush: true };
  frei("cat > a.md <<'E'\ngh pr create\nE", ohnePush);
  assert.match(pruefe(bash("bash <<'E'\ngh pr create\nE"), ohnePush) ?? '', /Der Dienst übernimmt/);
});

test('Bash: psql nur als Versionsabfrage und wörtlich gegen "$TEST_DATABASE_URL"', () => {
  const D = 'psql "$TEST_DATABASE_URL"';
  for (const c of [
    'psql --version', 'psql -V', 'grep x a; psql --version 2>/dev/null; ls', D, `${D} -c "select 1"`, `${D} -Atc 'select 1' | head`, `cd a && x=$(${D} -X -q -A -t -c 'select 1')`,
    `which psql; ${D} -c '\\d tabelle_a' -c '\\d tabelle_b' -Atc 'select count(*) from a' -c 'show work_mem' 2>&1 | head -50`, `${D} -c "\\d a"`,
  ]) assert.equal(pruefe(bash(c), u()), null, c);
  for (const c of [
    'psql', 'psql -c 1', 'psql --version; psql -c 1', 'psql --version -h x', 'psql -h localhost -p 5433 -c 1', 'psql postgres://x@localhost:5433/x', 'psql "$ANDERE_URL"', '/tmp/psql --version',
    // Schreibweise: nur in doppelten Anführungszeichen, ohne Klammern und Maskierung.
    'psql $TEST_DATABASE_URL', "psql '$TEST_DATABASE_URL'", 'psql "\\$TEST_DATABASE_URL"', 'psql "${TEST_DATABASE_URL}"', 'psql ${TEST_DATABASE_URL}', 'psql "$TEST_DATABASE_URL"x', 'psql "$TEST_DATABASE_URL?host=x"',
    // Weitere Argumente: anderes Ziel, Datei, Shell-Befehl in psql.
    `${D} -h x`, `${D} -d x`, `${D} x`, `${D} -f a.sql`, `${D} -c`, `${D} -c 1 -h x`, `${D} -v a=1 -c 1`, `${D} -c '\\! ls'`, `${D} -c "\\! ls"`, `${D} -c '\\c x'`, `${D} -c '\\d \`ls\`'`, `${D} -c '\\d x \\! ls'`,
    // Dynamische Werte.
    `${D} -c "$X"`, `${D} -c $X`, `${D} -c "$(cat a.sql)"`, `${D} -c $(cat a.sql)`, `${D} -c "\`cat a.sql\`"`, `${D} -c {1,-hx}`, `${D} $(echo -h x)`, `${D} \`echo -h x\``, `${D} "$@"`,
    // Eingabe statt -c.
    `cat a.sql | ${D}`, `${D} < a.sql`, `${D} <<'E'\n\\! ls\nE`, `${D} <<< '\\! ls'`,
    // Ziel im selben Aufruf geändert.
    `export TEST_DATABASE_URL=x; ${D}`, `TEST_DATABASE_URL=x; ${D} -c 1`, `unset TEST_DATABASE_URL; ${D} -c 1`, `read TEST_DATABASE_URL < a; ${D} -c 1`, `printf -v TEST_DATABASE_URL x; ${D} -c 1`, `export TEST_DATA""BASE_URL=x; ${D} -c 1`, `export "$n=x"; ${D} -c 1`, `printf -v "$n" x; ${D} -c 1`,
    `PGHOST=x ${D} -c 1`, `export PGHOSTADDR=1; ${D} -c 1`, `. ./a.sh; ${D} -c 1`, `source a.sh; ${D} -c 1`, `eval "$x"; ${D} -c 1`,
    // Hinter Vorsätzen und verschachtelt.
    `timeout 5 ${D} -c 1`, `env A=1 ${D} -c 1`, 'xargs psql --version', `bash -c '${D} -c 1'`, `echo "\`date\`"; ${D} -c 1`,
  ]) assert.match(pruefe(bash(c), u()) ?? '', /\(psql\) \(Bereich bash-sperre\)/, c);
});

test('Bash: nur die eine Push-Form, mit Diff-Prüfung', () => {
  for (const c of ['git push origin main', 'git push --force -u origin agent/PROJ-1', 'git push -u origin agent/PROJ-12', 'git -C /x push', 'git push -u origin agent/PROJ-1; ls', 'flock /tmp/x;ssh git push -u origin agent/PROJ-1', 'git push -u origin agent/PROJ-1 --force', 'bash -c "git push origin main"', 'git push>x']) {
    assert.match(pruefe(bash(c), u()) ?? '', /sieht nach einem Push aus|Bereich bash-sperre/, c);
  }
  assert.equal(pruefe(bash('  git push -u origin agent/PROJ-1  '), u(['apps/web/src/hooks.server.ts'])), null);
  assert.equal(pruefe(bash('flock /tmp/x git push -u origin agent/PROJ-1'), u()), null);
  assert.equal(pruefe(bash('git push -u origin agent/PROJ-1-2'), u()), null);
  assert.match(pruefe(bash('git push -u origin agent/PROJ-1-x'), u()) ?? '', /sieht nach einem Push aus/);
  assert.match(pruefe(bash('git push -u origin agent/PROJ-1'), u(['apps/api/src/jobs/a.ts'])) ?? '', /apps\/api\/src\/jobs\/a\.ts ist geändert.*Bereich jobs/);
  assert.match(pruefe(bash('gh pr create --title x'), u(['apps/api/src/services/quota.ts'])) ?? '', /Bereich quota/);
  assert.equal(pruefe(bash('gh pr create --title x'), u(['README.md'])), null);
  assert.equal(pruefe(bash('git status'), u(['packages/db/x.ts'])), null);
  for (const c of ['cat scripts/git-push-match.sh', 'git add .husky/pre-push', 'git commit -m "pre-push angepasst"']) assert.equal(pruefe(bash(c), u()), null, c);
  // Bekannte Härte: ein Commit-Text mit dem Wort push allein sperrt.
  const t = pruefe(bash('git commit -m "fix push"'), u()) ?? '';
  assert.equal(t, 'Gesperrt: „git commit -m "fix push"“ sieht nach einem Push aus. Erlaubt ist nur, als eigener Aufruf: git push -u origin agent/PROJ-1. War kein Push gemeint, formuliere den Befehl ohne das Wort push.');
});

test('Arbeitsbaum mit Zonen-Änderung sperrt alles außer Ablage und Zurücknehmen', () => {
  const zone = ['apps/web/src/lib/stores/consent.svelte.ts'];
  const t = pruefe(bash('ls'), u([], [], zone)) ?? '';
  assert.match(t, /^Der Arbeitsbaum enthält bereits eine uncommittete Änderung in einer Stoppzone\. Gesperrt: apps\/web\/src\/lib\/stores\/consent\.svelte\.ts ist geändert \(Bereich dsgvo\)\. Zurücknehmen darfst du .* höre auf\.$/);
  assert.match(pruefe(schreib(join(worktree, 'README.md')), u([], [], zone)) ?? '', /Bereich dsgvo/);
  assert.equal(pruefe(schreib(join(ablage, 'ergebnis.json')), u([], [], zone)), null);
  for (const c of ['git restore apps/web/src/lib/stores/consent.svelte.ts', 'git status', 'git diff origin/main', 'git reset --hard HEAD~1']) assert.equal(pruefe(bash(c), u([], [], zone)), null, c);
  for (const c of ['git restore x; rm y', 'git diff > x', 'git status && rm y', 'git log | sh', 'git show $(rm y)', 'echo git status']) assert.match(pruefe(bash(c), u([], [], zone)) ?? '', /Stoppzone/, c);
  assert.equal(pruefe(bash('ls'), u([], ['dsgvo'], zone)), null);
  assert.equal(pruefe(schreib(join(worktree, 'README.md')), u([], ['dsgvo'], zone)), null);
  assert.equal(pruefe(bash('ls'), u([], [], ['README.md'])), null);
});

const HOOK = fileURLToPath(new URL('./hook.ts', import.meta.url));
const starte = (env: Record<string, string>, eingabe: unknown) =>
  spawnSync(process.execPath, [HOOK], { input: typeof eingabe === 'string' ? eingabe : JSON.stringify(eingabe), env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8' });

test('Prozess: fehlende Umgebung, kaputtes Repo, echte Sperre, Durchlass', () => {
  const ohne = starte({}, schreib(join(worktree, 'a.ts')));
  assert.equal(ohne.status, 2);
  assert.match(ohne.stderr, /DIRIGENT_TICKET.*fehlt.*höre auf\./s);

  const env = { DIRIGENT_TICKET: 'PROJ-1', DIRIGENT_WORKTREE: worktree, DIRIGENT_ABLAGE: ablage, DIRIGENT_FREIGABE: '', DIRIGENT_BASIS: 'main', DIRIGENT_STOPPZONEN: 'ops/chef.toml', DIRIGENT_BEREICHE: '{}' };
  const kaputt = starte(env, schreib(join(worktree, 'a.ts')));
  assert.equal(kaputt.status, 2);
  assert.match(kaputt.stderr, /Hook ist gescheitert/);

  // Wegwerf-Repo mit origin/main als lokaler Ref; das echte Ziel-Repo bleibt unberührt.
  const git = (...a: string[]) => execFileSync('git', ['-C', worktree, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', worktree);
  mkdirSync(join(worktree, 'ops'));
  writeFileSync(join(worktree, 'ops/chef.toml'), CHEF);
  git('add', '.');
  git('commit', '-qm', 'x');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');

  const gesperrt = starte(env, schreib(join(worktree, 'apps/api/src/middleware/auth.ts')));
  assert.equal(gesperrt.status, 2);
  assert.match(gesperrt.stderr, /Bereich auth/);
  assert.equal(starte(env, schreib(join(worktree, 'README.md'))).status, 0);
  assert.equal(starte({ ...env, DIRIGENT_FREIGABE: 'auth' }, schreib(join(worktree, 'apps/api/src/middleware/auth.ts'))).status, 0);
  // Ohne stoppzonen_datei (leer) nur feste Zonen; fehlt die Variable, sperrt der Hook.
  assert.equal(starte({ ...env, DIRIGENT_STOPPZONEN: '' }, schreib(join(worktree, 'apps/api/src/middleware/auth.ts'))).status, 0);
  assert.equal(starte({ ...env, DIRIGENT_STOPPZONEN: '' }, schreib(join(worktree, '.claude/x'))).status, 2);
  const { DIRIGENT_STOPPZONEN: _, ...ohneZonen } = env;
  assert.match(starte(ohneZonen, schreib(join(worktree, 'README.md'))).stderr, /DIRIGENT_STOPPZONEN fehlt/);
  assert.equal(starte(env, '{kaputt').status, 2);
  // Tabelle [stoppzonen] als JSON: sperrt mit Bereich, FREIGABE öffnet; fehlt die Variable, ist sie leer oder falsch geformt, sperrt der Hook alles.
  const tab = { ...env, DIRIGENT_STOPPZONEN: '', DIRIGENT_BEREICHE: '{"datenbank":["db/**"]}' };
  const db = starte(tab, schreib(join(worktree, 'db/1.sql')));
  assert.equal(db.status, 2);
  assert.match(db.stderr, /Bereich datenbank/);
  assert.equal(starte({ ...tab, DIRIGENT_FREIGABE: 'datenbank' }, schreib(join(worktree, 'db/1.sql'))).status, 0);
  assert.equal(starte(tab, schreib(join(worktree, 'README.md'))).status, 0);
  assert.equal(starte(tab, schreib(join(worktree, '.claude/x'))).status, 2);
  const { DIRIGENT_BEREICHE: _b, ...ohneBereiche } = env;
  for (const [x, grund] of [[ohneBereiche, /DIRIGENT_BEREICHE fehlt oder ist leer/], [{ ...env, DIRIGENT_BEREICHE: '' }, /fehlt oder ist leer/],
    ...['{kaputt', '[]', 'null', '{"db":"x"}', '{"db":[]}', '{"db":[1]}', '{"ci":["x"]}'].map((v) => [{ ...env, DIRIGENT_BEREICHE: v }, /DIRIGENT_BEREICHE ungültig: /])] as [Record<string, string>, RegExp][]) {
    const r = starte(x, schreib(join(worktree, 'README.md')));
    assert.equal(r.status, 2, x.DIRIGENT_BEREICHE);
    assert.match(r.stderr, grund);
  }

  // Am Edit-Hook vorbei geänderte Zonen-Datei: jeder weitere Aufruf sperrt, Zurücknehmen geht.
  mkdirSync(join(worktree, 'apps/api/src/middleware'), { recursive: true });
  writeFileSync(join(worktree, 'apps/api/src/middleware/auth.ts'), 'x');
  const vorbei = starte(env, bash('ls'));
  assert.equal(vorbei.status, 2);
  assert.match(vorbei.stderr, /^Der Arbeitsbaum enthält bereits.*auth\.ts ist geändert \(Bereich auth\)/);
  assert.equal(starte(env, bash('git status')).status, 0);
  rmSync(join(worktree, 'apps'), { recursive: true });

  const push = bash('git push -u origin agent/PROJ-1');
  assert.equal(starte(env, push).status, 0);
  mkdirSync(join(worktree, 'neu/tief'), { recursive: true });
  writeFileSync(join(worktree, 'neu/tief/.env.lokal'), 'x');
  const unversioniert = starte(env, push);
  assert.equal(unversioniert.status, 2);
  assert.match(unversioniert.stderr, /neu\/tief\/\.env\.lokal ist geändert.*Bereich env/);
});

test('geaendert mitten im Konflikt-Merge: nur unaufgelöste Pfade aus git status', () => {
  const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', stdio: 'pipe' });
  const schreibe = (cwd: string, p: string, s: string) => (mkdirSync(join(cwd, p, '..'), { recursive: true }), writeFileSync(join(cwd, p), s));
  const konflikt = (datei: string) => {
    const r = mkdtempSync(join(tmpdir(), 'dirigent-merge-'));
    const o = join(r, 'o');
    const wt = join(r, 'wt');
    mkdirSync(o);
    g(o, 'init', '-q', '-b', 'main');
    for (const p of ['README.md', 'packages/db/src/schema/u.ts']) schreibe(o, p, 'a\n');
    g(o, 'add', '.');
    g(o, 'commit', '-qm', 'a');
    g(r, 'clone', '-q', o, wt);
    for (const p of ['README.md', 'packages/db/src/schema/u.ts']) schreibe(o, p, 'main\n');
    g(o, 'commit', '-qam', 'main');
    schreibe(wt, datei, 'zweig\n');
    g(wt, 'commit', '-qam', 'zweig');
    g(wt, 'fetch', '-q', 'origin', 'main');
    assert.throws(() => g(wt, 'merge', 'origin/main'));
    return wt;
  };
  const frei = konflikt('README.md');
  assert.deepEqual([...new Set(geaendert(frei, false))], ['README.md']);
  const um = { ...u(), worktree: frei, lokal: () => geaendert(frei, false) };
  assert.equal(pruefe(schreib(join(frei, 'README.md')), um), null);
  const zone = konflikt('packages/db/src/schema/u.ts');
  assert.match(pruefe(bash('ls'), { ...u(), worktree: zone, lokal: () => geaendert(zone, false) }) ?? '', /Bereich db/);
});

test('committete Zonen-Änderung sperrt nicht jeden Befehl, aber Push; uncommittete sperrt weiter (B1)', () => {
  const r = mkdtempSync(join(tmpdir(), 'dirigent-commit-'));
  const g = (...a: string[]) => execFileSync('git', ['-C', r, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'pipe' });
  const zone = 'apps/web/src/lib/stores/consent.svelte.ts';
  g('init', '-q', '-b', 'agent/PROJ-1');
  writeFileSync(join(r, 'README.md'), 'a');
  g('add', '.');
  g('commit', '-qm', 'a');
  g('update-ref', 'refs/remotes/origin/main', 'HEAD');
  mkdirSync(join(r, 'apps/web/src/lib/stores'), { recursive: true });
  writeFileSync(join(r, zone), 'x');
  g('add', '.');
  g('commit', '-qm', 'zone');
  const um = { ...u(), geaendert: () => geaendert(r, false), lokal: () => arbeitsbaum(r) };
  assert.equal(pruefe(bash('echo hi'), um), null);
  const push = pruefe(bash('git push -u origin agent/PROJ-1'), um) ?? '';
  assert.match(push, /consent\.svelte\.ts ist geändert \(im Branch gegen origin\/main oder im Arbeitsbaum\).*git revert.*Bereich dsgvo/);
  writeFileSync(join(r, zone), 'y');
  assert.match(pruefe(bash('echo hi'), um) ?? '', /^Der Arbeitsbaum enthält bereits eine uncommittete Änderung.*Bereich dsgvo/);
});

// Mit `git add -N` steht die Umbenennung in der zweiten Statusspalte („ R neu\0alt“), nicht in der ersten.
test('Umbenennung mit git add -N verdeckt keine Zonen-Änderung im Arbeitsbaum', () => {
  const zone = 'apps/web/src/lib/stores/consent.svelte.ts';
  const fall = (alt: string, neu: string, zoneAendern: boolean) => {
    const r = mkdtempSync(join(tmpdir(), 'dirigent-umbenannt-'));
    const g = (...a: string[]) => execFileSync('git', ['-C', r, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'pipe' });
    g('init', '-q', '-b', 'main');
    mkdirSync(join(r, 'apps/web/src/lib/stores'), { recursive: true });
    writeFileSync(join(r, zone), 'Zone\n'.repeat(20));
    writeFileSync(join(r, 'README.md'), 'Liesmich\n'.repeat(20));
    g('add', '.');
    g('commit', '-qm', 'a');
    renameSync(join(r, alt), join(r, neu));
    g('add', '-N', neu);
    if (zoneAendern) writeFileSync(join(r, zone), 'geändert');
    return { pfade: arbeitsbaum(r).sort(), gesperrt: /Bereich dsgvo/.test(pruefe(bash('ls'), { ...u(), lokal: () => arbeitsbaum(r) }) ?? '') };
  };
  assert.deepEqual({
    zoneUmbenannt: fall(zone, 'neu ü.ts', false),
    // Freie Datei umbenannt: ihr alter Name (beginnt mit R) darf den folgenden Eintrag nicht verschlucken.
    zoneGeaendert: fall('README.md', 'A.md', true),
  }, {
    zoneUmbenannt: { pfade: [zone, 'neu ü.ts'], gesperrt: true },
    zoneGeaendert: { pfade: ['A.md', 'README.md', zone], gesperrt: true },
  });
});

test('Arbeitsbaum: Kopien, Sonderzeichen im Namen, Konflikte UU und AA', () => {
  const r = mkdtempSync(join(tmpdir(), 'dirigent-status-'));
  const g = (...a: string[]) => execFileSync('git', ['-C', r, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', stdio: 'pipe' });
  const schreibe = (p: string, s: string) => writeFileSync(join(r, p), s);
  const alt = 'Rand ä\nzwei.txt';
  g('init', '-q', '-b', 'main');
  // Mit dieser Einstellung meldet git status ohne --no-renames auch Kopien mit zwei Pfaden.
  g('config', 'status.renames', 'copies');
  schreibe(alt, 'Zeile\n'.repeat(20));
  schreibe('uu.txt', 'a\n');
  g('add', '.');
  g('commit', '-qm', 'a');
  for (const add of [['add', '-A'], ['add', '-N', 'Kopie ü.txt']]) {
    schreibe('Kopie ü.txt', 'Zeile\n'.repeat(20));
    schreibe(alt, 'Zeile\n'.repeat(21));
    g(...add);
    // Ohne Kopie-Eintrag prüfte der Test nichts.
    assert.match(g('status', '--porcelain', '-z'), /^( C|C ) Kopie ü\.txt\0/);
    assert.deepEqual(arbeitsbaum(r).sort(), ['Kopie ü.txt', alt]);
    g('reset', '-q', '--hard');
  }

  const stand = (s: string) => { schreibe('uu.txt', s); schreibe('aa ä\n.txt', s); g('add', '.'); };
  g('switch', '-q', '-c', 'zweig');
  stand('zweig\n');
  g('commit', '-qm', 'zweig');
  g('switch', '-q', 'main');
  stand('main\n');
  schreibe('nur-main.txt', 'main\n');
  g('add', '.');
  g('commit', '-qm', 'main');
  g('switch', '-q', 'zweig');
  assert.throws(() => g('merge', 'main'));
  assert.deepEqual(g('status', '--porcelain', '-z').split('\0').filter(Boolean).sort(), ['A  nur-main.txt', 'AA aa ä\n.txt', 'UU uu.txt']);
  assert.deepEqual(arbeitsbaum(r).sort(), ['aa ä\n.txt', 'uu.txt']);
});

test('DIRIGENT_EVAL=1 sperrt jeden Push und schreibende gh-Befehle; DIRIGENT_EVAL_READONLY=1 sperrt Worktree-Schreiben aber erlaubt Ablage', () => {
  const pushUm = { ...u(), evalModus: true };
  assert.match(pruefe(bash('git push -u origin agent/PROJ-1'), pushUm) ?? '', /git push ist im Eval-Modus verboten/);
  assert.match(pruefe(bash('gh pr create --base main'), pushUm) ?? '', /gh-Befehle sind im Eval-Modus verboten/);
  assert.match(pruefe(bash('gh api repos/x/y/pulls/1/merge'), pushUm) ?? '', /gh-Befehle sind im Eval-Modus verboten/);
  assert.equal(pruefe(bash('git status'), pushUm), null);

  const roUm = { ...u(), evalModus: true, evalReadonly: true };
  assert.match(pruefe(schreib(join(worktree, 'README.md')), roUm) ?? '', /Eval read-only.*bereich eval-readonly/i);
  assert.equal(pruefe(schreib(join(ablage, '1-plan.md')), roUm), null);
});

// Stufe 1 (als_benutzer, DIRIGENT_OHNE_PUSH=1): die Session hat keinen GitHub-Zugang. Jeder Push (auch der sonst erlaubte) und jeder gh-Aufruf
// gesperrt, mit Anweisung „Der Dienst übernimmt“; Bestands-WORKFLOW.md mit altem Schritt 5 trifft genau hierauf. Ohne den Schalter wie bisher.
test('ohnePush (als_benutzer): git push und gh gesperrt mit Anweisung, Commit und Lesen frei; ohne Schalter unverändert', () => {
  const um = { ...u(), ohnePush: true };
  for (const c of ['git push -u origin agent/PROJ-1', 'git -C x push', 'gh pr create --base main --fill', 'gh auth status', 'env GH_X=1 gh pr view 1', 'cd a && gh run view 1 --log-failed', 'sudo -u x gh api /user', '/usr/bin/gh pr list']) {
    const t = pruefe(bash(c), um) ?? '';
    assert.match(t, /^Gesperrt: „.*“\. Der Dienst übernimmt Push und PR; du hast keinen GitHub-Zugang\. Committe alles, schreibe .*5-zusammenfassung\.md und .*ergebnis\.json mit \{"ergebnis":"review","text":"…"\} \(ohne „pr“\)/, c);
    assert.match(t, /dazu "inbetriebnahme": .*sonst \[\]\. .*erst nach einem echten Lauf in Betrieb/, c);
  }
  for (const c of ['git commit -qm "x [PROJ-1]"', 'git status', 'git fetch origin main', 'grep -r gh src', 'echo gh', 'git log --oneline']) assert.equal(pruefe(bash(c), um), null, c);
  // Ohne ohnePush: der erlaubte Push und gh pr create gehen wie bisher.
  assert.equal(pruefe(bash('git push -u origin agent/PROJ-1'), u()), null);
  assert.equal(pruefe(bash('gh pr create --base main'), u()), null);
});
