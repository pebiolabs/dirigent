// Liefert das HTML-Gerüst und statische Assets der dirigent-Oberfläche (ohne Framework, ohne Inline-Skripte).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Sprache } from './config.ts';

export const APP_CSS = readFileSync(fileURLToPath(new URL('./ui/app.css', import.meta.url)), 'utf8');
export const APP_JS = readFileSync(fileURLToPath(new URL('./ui/app.js', import.meta.url)), 'utf8');
// Auch das Startsymbol im Anwendungsmenü (src/installieren.ts).
export const APP_SYMBOL = readFileSync(fileURLToPath(new URL('./ui/symbol.svg', import.meta.url)), 'utf8');

export const OBERFLAECHE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

const escAttr = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function oberflaecheHtml(o: { sprache: Sprache; csrfToken?: string; schreibbar: boolean; titel?: string }): string {
  const lang = o.sprache === 'en' ? 'en' : 'de';
  const titel = escAttr(o.titel ?? 'dirigent');
  const token = escAttr(o.schreibbar ? (o.csrfToken ?? '') : '');
  const noscript =
    lang === 'en'
      ? 'JavaScript is disabled. Live snapshot available at /stand.json.'
      : 'JavaScript ist deaktiviert. Rohdaten liegen unter /stand.json.';
  return [
    '<!doctype html>',
    `<html lang="${lang}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<meta name="dirigent-token" content="${token}">`,
    `<meta name="dirigent-schreibbar" content="${o.schreibbar ? '1' : '0'}">`,
    `<title>${titel}</title>`,
    '<link rel="icon" type="image/svg+xml" href="/symbol.svg">',
    '<link rel="stylesheet" href="/app.css">',
    '<script defer src="/app.js"></script>',
    '</head>',
    '<body>',
    '<div id="app"></div>',
    `<noscript><p>${noscript}</p></noscript>`,
    '</body>',
    '</html>',
  ].join('');
}
