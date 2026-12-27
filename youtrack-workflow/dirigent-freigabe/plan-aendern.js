const { aktion, c } = require('./aktion');

// Änderungswunsch zum Plan: der Text ist keine Freigabe (dirigent erkennt nur ein kurzes, vorbehaltloses Ja) → Neuplanung.
exports.rule = aktion({
  title: 'Plan ändern',
  command: 'dirigent plan aendern',
  passt: (t) => c.istPlanFrage(t),
  text: (_, eingabe) => `Änderung: ${eingabe}`,
  eingabe: 'Was soll am Plan anders werden?',
});
