// Geheimnis-Bereinigung für alles, was den Dienst verlässt (Tracker-Kommentare, /stand.json, Benachrichtigungen, Update-Fehler).
// Eine Stelle für die Muster: dirigent.ts, benachrichtigung.ts und update-bootstrap.ts importieren sie.
// Boot-Regel: nur node:*-Module (update-bootstrap.ts läuft vor allen externen Imports); darum hier keine Abhängigkeit zu prozess.ts.

export type BereinigeOpt = {
  // Bekannte Geheimnis-Werte (Tokens aus der Umgebung, Webhook-URL); zuerst ersetzt, längste zuerst gehört dem Aufrufer.
  bekannt?: readonly string[];
  // 'alle': jede Query (?…) fällt weg; 'url': nur die Query hinter http(s)-URLs.
  query?: 'alle' | 'url';
  // Auch JSON-Felder wie "token":"…" ersetzen.
  json?: boolean;
};

// Zeilenumbrüche und Leerraum bleiben erhalten (die Muster greifen nur auf \S+ bzw. Teile einer Zeile).
export function bereinigeGeheimnisse(text: string, o: BereinigeOpt = {}): string {
  let out = String(text ?? '');
  for (const s of o.bekannt ?? []) if (s) out = out.split(s).join('***');
  out = out.replace(/:\/\/[^/\s:@]+:[^/\s@]+@/g, '://***@');
  if (o.query === 'alle') out = out.replace(/\?[^\s]*/g, '');
  else if (o.query === 'url') out = out.replace(/https?:\/\/\S+/gi, (u) => u.split('?', 1)[0]);
  out = out
    .replace(/\bBearer\s+\S+/gi, 'Bearer ***')
    .replace(/\bperm:[^\s]+/gi, 'perm:***')
    .replace(/\bgh[pousr]_[A-Za-z0-9_]+/g, '***')
    .replace(/\bsk-[A-Za-z0-9_-]+/g, '***')
    .replace(/\b(token|password|passwort|secret|api_?key)=\S+/gi, '$1=***');
  if (o.json) out = out.replace(/"(token|secret|password|passwort|api_?key|authorization)"\s*:\s*"[^"]*"/gi, '"$1":"***"');
  return out;
}

// Text eines Tracker-Kommentars: wie oben, Formatierung bleibt (Markdown, Zeilen, Zitate).
export const bereinigeKommentar = (text: string, bekannt: readonly string[] = []) => bereinigeGeheimnisse(text, { bekannt, query: 'url', json: true });
