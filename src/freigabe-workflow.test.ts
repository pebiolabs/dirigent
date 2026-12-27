import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { freigabenVon, planJa } from '../test/freigaben.ts';
import { TEXTE, V } from './texte.ts';

const app = new URL('../youtrack-workflow/dirigent-freigabe/', import.meta.url);
const lies = (name: string) => readFileSync(new URL(name, app), 'utf8');
const entities = {
  State: { fieldType: 'state' }, EnumField: { fieldType: 'enum' }, Field: { stringType: 'string' },
  Issue: { action: (regel: unknown) => regel },
};
// YouTrack stellt exports und require bereit. Kein Node-Modul und kein echter Tracker.
function lade(name: string): Record<string, any> {
  if (name === '@jetbrains/youtrack-scripting-api/entities') return entities;
  const exports = {};
  runInNewContext(lies(name + '.js'), { exports, require: lade }, { filename: name });
  return exports;
}
const regeln = ['plan-freigeben', 'plan-zonen-freigeben', 'plan-aendern', 'antworten'].map((name) => lade(name).rule);
const freigabe = ['eva'];
const bots = ['dienst'];
function kontext(text: string) {
  const State = { Blocked: {}, Ready: {} };
  const Agent = { plan: {}, auto: {} };
  const currentUser = { login: 'eva' };
  const kommentare: string[] = [];
  const issue = {
    isReported: true, fields: { State: State.Blocked, Agent: Agent.plan },
    comments: [{ text, created: 2, author: { login: 'dienst' } },
      { text: V + ' Ende', created: 3, author: { login: 'fremd' } },
      { text: V + ' früher', created: 1, author: { login: 'dienst' } }],
    addComment: (text: string, autor: unknown) => { assert.equal(autor, currentUser); kommentare.push(text); },
  };
  const settings = { freigabe_logins: 'andi, eva', bot_logins: 'alt, dienst' };
  return { issue, currentUser, settings, State, Agent, userInput: 'OK, ändere X\nFREIGABE: auth', kommentare };
}

for (const [sprache, T] of Object.entries(TEXTE)) {
  const frage = `${V} ${T.frage}: `;
  const plan = frage + T.planZurFreigabe + ': P';
  const zonen = T.stoppzonenImPlan([T.zone('a', 'zahlung'), T.zone('b', 'auth'), T.zone('c', 'auth')].join(', '));
  const fest = T.festeZonenImPlan(T.zone('ops/chef.toml', 'dirigent-fest'));

  test(`${sprache}: Aktionsauswahl, Autor, Status und Freigabe beim Dienst`, () => {
    for (const [text, erlaubt] of [[plan, [0, 2]], [plan + zonen, [1, 2]], [plan + fest, [2]],
      [plan + zonen + fest, [2]], [frage + 'auth?', [3]], [V + ' Ende', []]] as [string, number[]][]) {
      regeln.forEach((regel, i) => {
        const ctx = kontext(text);
        if (i % 2) ctx.issue.fields.Agent = ctx.Agent.auto;
        assert.equal(regel.guard(ctx), erlaubt.includes(i), regel.title + text);
        regel.action(ctx);
        if (!erlaubt.includes(i)) {
          assert.deepEqual(ctx.kommentare, []);
          assert.equal(ctx.issue.fields.State, ctx.State.Blocked);
          return;
        }
        assert.equal(ctx.issue.fields.State, ctx.State.Ready);
        assert.deepEqual(ctx.kommentare, [['ok', 'ok\nFREIGABE: zahlung\nFREIGABE: auth', 'Änderung: ' + ctx.userInput, 'Antwort: ' + ctx.userInput][i]]);
        const ks = [{ text: plan + zonen, erstellt: 0, autor: 'dienst' }, { text, erstellt: 1, autor: 'dienst' },
          { text: ctx.kommentare[0], erstellt: 2, autor: 'eva' }];
        assert.equal(planJa(ks, freigabe, bots), i < 2);
        assert.deepEqual(freigabenVon(ks, freigabe, bots), i === 1 ? ['zahlung', 'auth'] : []);
      });
    }
  });
}

test('Projekt-Einstellungen, echte State- und Agent-Werte und Bot-Autor sind Pflicht', () => {
  const settings = JSON.parse(lies('settings.json')).properties;
  for (const k of ['freigabe_logins', 'bot_logins']) assert.equal(settings[k]['x-scope'], 'PROJECT');
  for (const r of regeln) {
    assert.equal(r.requirements.Agent.type, entities.EnumField.fieldType);
    assert.ok(r.requirements.Agent.plan && r.requirements.Agent.auto);
  }
  for (const aendere of [
    (c) => { c.settings.freigabe_logins = ''; }, (c) => { c.currentUser.login = 'freigeber'; },
    (c) => { c.settings.bot_logins = 'anderer'; }, (c) => { c.issue.fields.State = {}; },
    (c) => { c.issue.fields.Agent = {}; }, (c) => { c.issue.isReported = false; },
  ] as ((c: ReturnType<typeof kontext>) => void)[]) {
    const ctx = kontext('[dirigent] Frage: Plan zur Freigabe: P');
    aendere(ctx);
    assert.ok(regeln.every((r) => !r.guard(ctx)));
  }
});

test('Setup statisch: Manifest, fester CLI-Stand, Token vor CLI, Projektprüfung vor und nach Attach, danach App-Einstellungen', () => {
  const skript = readFileSync(new URL('../bin/setup-youtrack.sh', import.meta.url), 'utf8');
  assert.equal(JSON.parse(lies('manifest.json')).name, 'dirigent-freigabe');
  assert.match(skript, /YOUTRACK_API_TOKEN:\?[\s\S]*WF="\$\{1:-WORKFLOW.md\}"[\s\S]*ladeWorkflow\(process.env.WF\)[\s\S]*freigabe_logins[\s\S]*bot_logins[\s\S]*export YOUTRACK_HOST/);
  // Fester CLI-Stand; das Paket hat zwei Befehle, also -p und Befehlsname. Nur der Admin-Token, nicht der des Dienstes.
  assert.match(skript, /env -u YOUTRACK_TOKEN .*npx -y -p @jetbrains\/youtrack-apps-tools@\d+\.\d+\.\d+ youtrack-app "/);
  assert.deepEqual([...skript.matchAll(/cli (app|project) (\w+)/g)].map((m) => m[2]), ['validate', 'upload', 'apps', 'attach', 'apps', 'settings', 'settings']);
  assert.match(skript, /cli app settings-set --app "\$app" --project "\$projekt" --settings "\$einstellungen"/);
  assert.match(skript, /if ! verbunden .*then\s+cli app attach/);
  assert.match(skript, /if ! verbunden .*then\s+echo .*\s+exit 1/);
});
