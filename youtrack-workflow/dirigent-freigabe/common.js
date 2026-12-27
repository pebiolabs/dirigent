// Gemeinsame Teile der Freigabe-Aktionen. Ohne YouTrack-Abhängigkeit, damit src/freigabe-workflow.test.ts sie prüft.
// Die Texte müssen zu src/texte.ts passen (der Test vergleicht sie); die Logins zu freigabe_logins in WORKFLOW.md.
const V = '[dirigent]';
const FRAGE = ['Frage:', 'Question:'];
const PLAN = ['Frage: Plan zur Freigabe', 'Question: Plan for approval'];
const ZONEN_SATZ = ['Der Plan berührt Stoppzonen: ', 'The plan touches stop zones: '];

exports.letzteDirigent = function (kommentare, bots) {
  let letzte = null;
  kommentare.forEach((k) => {
    if (k.author && bots.includes(k.author.login) && k.text && k.text.startsWith(V)
      && (!letzte || k.created > letzte.created)) letzte = k;
  });
  return letzte;
};

exports.istPlanFrage = (text) => PLAN.some((p) => text.startsWith(`${V} ${p}`));
exports.istFrage = (text) => FRAGE.some((p) => text.startsWith(`${V} ${p}`));

exports.freigebbar = (text) => exports.istPlanFrage(text)
  && !/^(Der Plan berührt feste Zonen|The plan touches fixed zones):/m.test(text);

// Bereiche aus dem Satz „Der Plan berührt Stoppzonen: <pfad> (Bereich x), …“ (nur freigebbare; feste Zonen stehen in einem anderen Satz).
exports.zonen = function (text) {
  const zeile = text.split('\n').reverse().find((z) => ZONEN_SATZ.some((s) => z.startsWith(s)));
  if (!zeile) return [];
  const re = /\((?:Bereich|area) ([\w-]+)\)/g;
  const l = [];
  for (let m = re.exec(zeile); m; m = re.exec(zeile)) if (!l.includes(m[1].toLowerCase())) l.push(m[1].toLowerCase());
  return l;
};

// Kommentar für „Plan + Stoppzonen freigeben“: erste Zeile ok (Plan-Freigabe), danach je Bereich eine FREIGABE-Zeile (verarbeite in src/dirigent.ts).
exports.freigabeText = (bereiche) => ['ok', ...bereiche.map((b) => `FREIGABE: ${b}`)].join('\n');
