const { aktion, c } = require('./aktion');

// Gibt den Plan und genau die Bereiche frei, die dirigents Frage als freigebbar nennt.
exports.rule = aktion({
  title: 'Plan + Stoppzonen freigeben',
  command: 'dirigent plan ok zonen',
  passt: (t) => c.freigebbar(t) && c.zonen(t).length > 0,
  text: (frage) => c.freigabeText(c.zonen(frage)),
});
