import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Plugin-Katalog im Repo-Root und das Plugin unter plugin/ (Skill dirigent-einrichten); Prüfung am echten CLI: claude plugin validate.
const DIR = fileURLToPath(new URL('..', import.meta.url));
const json = (p: string) => JSON.parse(readFileSync(join(DIR, p), 'utf8'));

test('katalog: marketplace.json und plugin.json lesbar, source existiert, Namen gleich, kein version, SKILL.md mit Frontmatter', () => {
  const m = json('.claude-plugin/marketplace.json');
  assert.equal(m.name, 'pebiolabs-dirigent');
  assert.equal(m.owner?.name, 'Pebio Labs');
  assert.equal(m.plugins.length, 1);
  const [e] = m.plugins;
  assert.equal(e.source, './plugin');
  assert.ok(statSync(join(DIR, e.source)).isDirectory());
  const p = json(join(e.source, '.claude-plugin/plugin.json'));
  assert.equal(p.name, e.name);
  assert.equal(p.name, 'dirigent');
  assert.equal(p.license, 'MIT');
  assert.equal(p.version, undefined); // Nutzer folgen jedem Commit
  const skill = readFileSync(join(DIR, e.source, 'skills/dirigent-einrichten/SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: dirigent-einrichten\ndescription: .+\n---\n/);
  assert.equal(existsSync(join(DIR, '.claude/skills')), false); // eine Kopie, kein Projekt-Skill
  assert.equal(existsSync(join(DIR, e.source, 'bin')), false); // bin/ im Plugin käme in den PATH jeder Session
});
