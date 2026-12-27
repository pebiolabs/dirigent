// Voraussetzung eines Tests als skip-Wert: lokal überspringen (Grund als Text), im CI-Job, der sie verlangt, sofort scheitern.
//   art 'ci' (bwrap, ACL): Pflicht mit DIRIGENT_CI=1 oder DIRIGENT_CI_INTEGRATION=1
//   art 'integration' (Probe-Benutzer, Benutzer-Bus): Pflicht mit DIRIGENT_CI_INTEGRATION=1
// Ohne diese Variablen verhalten sich die Tests wie vorher. Erlaubte Skip-Gründe im CI: .github/skip-erlaubt.txt.
export function brauche(grund: string, ok: boolean, art: 'ci' | 'integration' = 'ci'): string | false {
  if (ok) return false;
  const pflicht = process.env.DIRIGENT_CI_INTEGRATION === '1' || (art === 'ci' && process.env.DIRIGENT_CI === '1');
  if (pflicht) throw new Error(`Voraussetzung fehlt im CI (${art}): ${grund}`);
  return grund;
}
