const { aktion, c } = require('./aktion');

// Antwort auf eine sonstige Frage von dirigent (nicht Plan, nicht „Angehalten“: dort sagt der Kommentar selbst, welcher Status richtig ist).
exports.rule = aktion({
  title: 'Antworten',
  command: 'dirigent antworten',
  passt: (t) => c.istFrage(t) && !c.istPlanFrage(t),
  text: (_, eingabe) => `Antwort: ${eingabe}`,
  eingabe: 'Antwort an dirigent',
});
