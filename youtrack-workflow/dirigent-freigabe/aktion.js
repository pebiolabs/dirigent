const entities = require('@jetbrains/youtrack-scripting-api/entities');
const c = require('./common');

const logins = (wert) => (wert || '').split(',').map((s) => s.trim()).filter(Boolean);

exports.aktion = function ({ title, command, passt, text, eingabe }) {
  function frage(ctx) {
    const i = ctx.issue;
    const blockiert = i.fields.State === ctx.State.Blocked;
    if (!i.isReported || !blockiert) return null;
    if (i.fields.Agent !== ctx.Agent.plan && i.fields.Agent !== ctx.Agent.auto) return null;
    if (!logins(ctx.settings.freigabe_logins).includes(ctx.currentUser.login)) return null;
    const letzte = c.letzteDirigent(i.comments, logins(ctx.settings.bot_logins));
    return letzte && passt(letzte.text) ? letzte.text : null;
  }

  const regel = {
    title,
    command,
    guard: (ctx) => !!frage(ctx),
    action: (ctx) => {
      const letzte = frage(ctx);
      if (!letzte) return;
      ctx.issue.addComment(text(letzte, ctx.userInput), ctx.currentUser);
      ctx.issue.fields.State = ctx.State.Ready;
    },
    requirements: {
      State: { type: entities.State.fieldType, Blocked: {}, Ready: {} },
      Agent: { type: entities.EnumField.fieldType, plan: {}, auto: {} },
    },
  };
  if (eingabe) regel.userInput = { type: entities.Field.stringType, description: eingabe };
  return entities.Issue.action(regel);
};
exports.c = c;
