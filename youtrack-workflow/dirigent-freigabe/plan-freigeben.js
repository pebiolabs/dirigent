const { aktion, c } = require('./aktion');

// Nur ohne freigebbare Stoppzonen; mit Zonen gibt es „Plan + Stoppzonen freigeben“.
exports.rule = aktion({
  title: 'Plan freigeben',
  command: 'dirigent plan ok',
  passt: (t) => c.freigebbar(t) && !c.zonen(t).length,
  text: () => 'ok',
});
