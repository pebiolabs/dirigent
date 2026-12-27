import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  MAX_BLOCKED_EINTRAEGE,
  bekannteSecretWerte,
  bereinigeBenachrichtigung,
  erstelleBenachrichtiger,
  neutralisiereMentions,
  ntfyHeaderSicher,
  sendeDesktop,
  sendeWebhook,
  type BlockedEreignis,
} from './benachrichtigung.ts';
import { merkeTokenNamen } from './prozess.ts';

const BASIS_EV: BlockedEreignis = {
  ticket: 'PROJ-42',
  titel: 'Stoppzone prüfen für Zahlung?',
  art: 'frage',
  grund: 'Plan zur Freigabe berührt Auth?',
  url: 'https://tracker.example.com/issue/PROJ-42',
  phase: 'freigabe',
  zeit: '2026-12-18T08:00:00.000Z',
  sprache: 'de',
};

test('Redaktion, Mentions-Neutralisierung und ntfyHeaderSicher', () => {
  merkeTokenNamen(['TEST_CUSTOM_SECRET']);
  const hookUrl = 'https://hooks.example.com/services/T000/geheim-pfad-teil?sig=secret';
  const secrets = bekannteSecretWerte({ TEST_CUSTOM_SECRET: 'mein-test-geheimnis' }, [hookUrl, 'zweites-token-123']);
  const text = 'Fehler bei mein-test-geheimnis mit Bearer abcdef123 und https://u:p@host.de/path?token=xyz sowie geheim-pfad-teil und „Frage?“ am Ende ' + 'x'.repeat(250);
  const sauber = bereinigeBenachrichtigung(text, secrets, 220);

  assert.equal(sauber.includes('mein-test-geheimnis'), false);
  assert.equal(sauber.includes('abcdef123'), false);
  assert.equal(sauber.includes('u:p@'), false);
  assert.equal(sauber.includes('token=xyz'), false);
  assert.equal(sauber.includes('geheim-pfad-teil'), false);
  assert.match(sauber, /„Frage\?“/);
  assert.ok(sauber.length <= 220);

  // Deutsche Frage bleibt erhalten; auch kurze Secrets (4–5 Zeichen) werden redigiert
  assert.equal(bereinigeBenachrichtigung('Plan zur Freigabe? Bitte prüfen.', [], 120), 'Plan zur Freigabe? Bitte prüfen.');
  assert.equal(bereinigeBenachrichtigung('Fehler mit abcde', bekannteSecretWerte({}, ['abcde'])), 'Fehler mit ***');

  // Slack/Discord Mentions werden entschärft
  const neutral = neutralisiereMentions('Hallo @everyone und @here sowie <!channel> und <@U12345>');
  assert.equal(neutral.includes('@everyone'), false);
  assert.equal(neutral.includes('@here'), false);
  assert.equal(neutral.includes('<!channel>'), false);
  assert.equal(neutral.includes('<@U12345>'), false);

  // ntfy-Header enthält nur sichere ISO-8859-1-Zeichen ohne CR/LF
  const header = ntfyHeaderSicher('[dirigent] „Frage“ → Äöüß — Test\r\nInject: x 😀');
  assert.equal(/[\r\n]/.test(header), false);
  for (const ch of header) {
    const c = ch.charCodeAt(0);
    assert.ok((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff), `Unsicheres Header-Zeichen: ${ch}`);
  }
});

test('sendeWebhook: Formate json/ntfy/slack/discord, mit_grund=false, Fail-Closed und HTTP-Fehler', async () => {
  const aufrufe: { url: string; init: RequestInit }[] = [];
  const mockFetch = (async (url: string, init: RequestInit) => {
    aufrufe.push({ url, init });
    return new Response('ok', { status: 200 });
  }) as unknown as typeof fetch;
  const fehler: string[] = [];

  // 1. json + Bearer Token
  const resJson = await sendeWebhook(BASIS_EV, 'Grund A', 'Titel A', {
    webhook_url: 'https://hook.example.com/geheim-endpoint',
    webhook_format: 'json',
    webhook_token_env: 'TEST_WEBHOOK_TOK',
  }, { holen: mockFetch, env: { TEST_WEBHOOK_TOK: 'testwert-webhook-token' }, logFehler: (m) => fehler.push(m) });
  assert.equal(resJson, 'ok');
  assert.equal(aufrufe[0].init.redirect, 'error');
  assert.equal((aufrufe[0].init.headers as Record<string, string>).Authorization, 'Bearer testwert-webhook-token');
  const jsonBody = JSON.parse(String(aufrufe[0].init.body));
  assert.equal(jsonBody.ticket, 'PROJ-42');
  assert.equal(jsonBody.grund, 'Grund A');

  // 2. ntfy mit mit_grund=false + Sonderzeichen
  const resNtfy = await sendeWebhook(BASIS_EV, 'Geheimer Grund', 'Titel „Ntfy“ → ✓', {
    webhook_url: 'https://ntfy.example.com/dirigent',
    webhook_format: 'ntfy',
    mit_grund: false,
  }, { holen: mockFetch, logFehler: (m) => fehler.push(m) });
  assert.equal(resNtfy, 'ok');
  const ntfyHeaders = aufrufe[1].init.headers as Record<string, string>;
  assert.equal(ntfyHeaders.Tags, 'question');
  assert.ok(ntfyHeaders.Title.includes('PROJ-42'));
  assert.equal(String(aufrufe[1].init.body).includes('Geheimer Grund'), false);

  // 3. slack & discord (neutralisierte Mentions + allowed_mentions)
  await sendeWebhook(BASIS_EV, 'Achte @everyone', 'Titel <!here>', {
    webhook_url: 'https://hooks.slack.example.com/services/a/b',
    webhook_format: 'slack',
  }, { holen: mockFetch });
  const slackBody = JSON.parse(String(aufrufe[2].init.body));
  assert.equal(slackBody.text.includes('@everyone'), false);
  assert.equal(slackBody.text.includes('<!here>'), false);

  await sendeWebhook(BASIS_EV, 'Ping @here', 'Titel', {
    webhook_url: 'https://discord.example.com/api/webhooks/1/2',
    webhook_format: 'discord',
  }, { holen: mockFetch });
  const discordBody = JSON.parse(String(aufrufe[3].init.body));
  assert.deepEqual(discordBody.allowed_mentions, { parse: [] });
  assert.equal(discordBody.content.includes('@here'), false);

  // 4. Fail-Closed bei fehlendem oder leerem webhook_token_env -> KEIN fetch
  const vorher = aufrufe.length;
  const failMissing = await sendeWebhook(BASIS_EV, 'Grund', 'Titel', {
    webhook_url: 'https://geheim.example.com/pfad',
    webhook_token_env: 'FEHLENDER_TOKEN',
  }, { holen: mockFetch, env: { FEHLENDER_TOKEN: '   ' }, logFehler: (m) => fehler.push(m) });
  assert.equal(failMissing, 'fehler');
  assert.equal(aufrufe.length, vorher);
  assert.equal(fehler.at(-1)?.includes('https://'), false);

  // 5. HTTP 500 zählt als Fehler und loggt weder URL noch Response-Body
  const errFetch = (async () => new Response('sensitive response body https://x', { status: 500 })) as unknown as typeof fetch;
  const fail500 = await sendeWebhook(BASIS_EV, 'Grund', 'Titel', {
    webhook_url: 'https://geheim.example.com/sekretpfad',
  }, { holen: errFetch, logFehler: (m) => fehler.push(m) });
  assert.equal(fail500, 'fehler');
  assert.equal(fehler.at(-1)?.includes('sekretpfad'), false);
  assert.equal(fehler.at(-1)?.includes('sensitive'), false);
  assert.match(fehler.at(-1)!, /HTTP 500/);
});

test('sendeDesktop & erstelleBenachrichtiger: Deduplizierung, Persistenz und In-Flight-Reset-Schutz', async () => {
  const desktopAufrufe: [string, string][] = [];
  const resDesk = await sendeDesktop({ ...BASIS_EV, titel: '-f Gefahr' }, 'Grund', '-f Gefahr', { desktop: true }, {
    desktopFn: (t, k) => void desktopAufrufe.push([t, k]),
  });
  assert.equal(resDesk, 'ok');
  assert.equal(desktopAufrufe.length, 1);

  const dir = mkdtempSync(join(tmpdir(), 'dirigent-ben-'));
  try {
    const pfad = join(dir, '.dirigent', 'blocked-meldungen.json');
    let webhookCount = 0;
    let loeseFetch!: () => void;
    let hangFetch = false;
    const holen = (async () => {
      webhookCount++;
      if (hangFetch) await new Promise<void>((r) => { loeseFetch = r; });
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;

    const mgr = erstelleBenachrichtiger({
      dateiPfad: () => pfad,
      holen,
      desktopFn: () => {},
      env: { WEBHOOK_TOK: 'testwert-webhook-token' },
    });

    mgr.meldeBlocked({
      ...BASIS_EV,
      grund: 'Problem mit testwert-webhook-token',
      konfig: { webhook_url: 'https://hook.example.com/abc', webhook_token_env: 'WEBHOOK_TOK', desktop: false },
    });
    await mgr.warteAufAlle();
    assert.equal(webhookCount, 1);
    assert.equal(mgr.eintragVon('PROJ-42')?.kanaele.webhook, 'ok');
    assert.equal(mgr.eintragVon('PROJ-42')?.grund_kurz.includes('testwert-webhook-token'), false);

    // Gleiches Ereignis wird nicht erneut gesendet
    mgr.meldeBlocked({
      ...BASIS_EV,
      grund: 'Problem mit testwert-webhook-token',
      konfig: { webhook_url: 'https://hook.example.com/abc', webhook_token_env: 'WEBHOOK_TOK', desktop: false },
    });
    await mgr.warteAufAlle();
    assert.equal(webhookCount, 1);

    // Neustart über frische Instanz lädt gespeicherten Stand
    const mgr2 = erstelleBenachrichtiger({ dateiPfad: () => pfad, holen, desktopFn: () => {}, env: { WEBHOOK_TOK: 'testwert-webhook-token' } });
    assert.equal(mgr2.eintragVon('PROJ-42')?.kanaele.webhook, 'ok');
    mgr2.meldeBlocked({
      ...BASIS_EV,
      grund: 'Problem mit testwert-webhook-token',
      konfig: { webhook_url: 'https://hook.example.com/abc', webhook_format: 'json', webhook_token_env: 'WEBHOOK_TOK', desktop: false },
    });
    await mgr2.warteAufAlle();
    assert.equal(webhookCount, 1);

    // Wenn während eines laufenden Sendevorgangs entfernt wird, darf das Ergebnis ihn nicht wiederbeleben
    mgr2.entferne('PROJ-42');
    assert.equal(mgr2.eintragVon('PROJ-42'), null);
    hangFetch = true;
    mgr2.meldeBlocked({
      ...BASIS_EV,
      grund: 'Neuer Grund',
      konfig: { webhook_url: 'https://hook.example.com/abc', desktop: false },
    });
    mgr2.entferne('PROJ-42');
    loeseFetch();
    await mgr2.warteAufAlle();
    assert.equal(mgr2.eintragVon('PROJ-42'), null);

    // In-Flight -> entferne -> erneuter Blockierungszyklus mit identischem Grund sendet neu und wird vom Alt-Job nicht überschrieben
    hangFetch = true;
    let calls = 0;
    const loeser: ((ok: boolean) => void)[] = [];
    const mgrZyklus = erstelleBenachrichtiger({
      dateiPfad: () => join(dir, '.dirigent', 'zyklus.json'),
      holen: (async () => {
        calls++;
        const ok = await new Promise<boolean>((r) => loeser.push(r));
        return new Response('ok', { status: ok ? 200 : 500 });
      }) as unknown as typeof fetch,
      desktopFn: () => {},
    });
    mgrZyklus.meldeBlocked({ ...BASIS_EV, grund: 'Selber Grund', konfig: { webhook_url: 'https://hook.example.com/a', desktop: false } });
    mgrZyklus.entferne('PROJ-42');
    mgrZyklus.meldeBlocked({ ...BASIS_EV, grund: 'Selber Grund', konfig: { webhook_url: 'https://hook.example.com/a', desktop: false } });
    assert.equal(calls, 2);
    // Alter Zyklus endet mit 200, neuer mit 500 -> Status im neuen Zyklus muss 'fehler' bleiben!
    loeser[0](true);
    loeser[1](false);
    await mgrZyklus.warteAufAlle();
    assert.equal(mgrZyklus.eintragVon('PROJ-42')?.kanaele.webhook, 'fehler');

    // Verdrängung über MAX_BLOCKED_EINTRAEGE hinaus: älteste fliegen in Speicher und Datei gemeinsam raus
    const mgrVoll = erstelleBenachrichtiger({ dateiPfad: () => join(dir, '.dirigent', 'voll.json') });
    for (let i = 0; i <= MAX_BLOCKED_EINTRAEGE; i++) {
      mgrVoll.meldeBlocked({
        ...BASIS_EV,
        ticket: `PROJ-${1000 + i}`,
        zeit: new Date(Date.parse('2026-12-18T00:00:00.000Z') + i * 1000).toISOString(),
        konfig: {},
      });
    }
    assert.equal(mgrVoll.alleTickets().length, MAX_BLOCKED_EINTRAEGE);
    assert.equal(mgrVoll.eintragVon('PROJ-1000'), null);
    assert.ok(mgrVoll.eintragVon(`PROJ-${1000 + MAX_BLOCKED_EINTRAEGE}`));
    const mgrVoll2 = erstelleBenachrichtiger({ dateiPfad: () => join(dir, '.dirigent', 'voll.json') });
    assert.equal(mgrVoll2.alleTickets().length, MAX_BLOCKED_EINTRAEGE);
    assert.equal(mgrVoll2.eintragVon('PROJ-1000'), null);
    assert.ok(mgrVoll2.eintragVon(`PROJ-${1000 + MAX_BLOCKED_EINTRAEGE}`));

    // Symlink als Ziel wird beim Schreiben verworfen
    mkdirSync(join(dir, 'z'), { recursive: true });
    const ziel = join(dir, 'z', 'ziel.json');
    writeFileSync(ziel, '{}');
    const symPfad = join(dir, '.dirigent', 'sym-blocked.json');
    symlinkSync(ziel, symPfad);
    const fehler: string[] = [];
    const mgrSym = erstelleBenachrichtiger({ dateiPfad: () => symPfad, logFehler: (m) => fehler.push(m) });
    mgrSym.meldeBlocked({ ...BASIS_EV, konfig: {} });
    assert.ok(fehler.length >= 1);
    assert.equal(readFileSync(ziel, 'utf8'), '{}');
    assert.equal(existsSync(pfad), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
