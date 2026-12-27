import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bauPeakAusHistorie, liesHost, schlageKapazitaetVor } from './kapazitaet.ts';

const ohneText = (k: ReturnType<typeof schlageKapazitaetVor>) => { const { begruendung: _, ...r } = k; return r; };

test('Referenzprofil Eigenbetrieb: 32-GB-Rechner (33,07 GB dezimal laut MemTotal), 20 Kerne, Bau 8 GB', () => {
  const soll = { max_parallel: 4, max_bau: 2, min_ram_gb: 10, min_ram_bau_gb: 11, ram_high_bau_gb: 8 };
  // 32292384 kB × 1024 / 1e9 = 33,07 GB; die ältere Angabe „30“ (GiB-nah) ergibt dasselbe.
  for (const hostRamGb of [33.07, 30]) {
    const k = schlageKapazitaetVor({ hostRamGb, kerne: 20, bauPeakGb: 8 });
    assert.deepEqual(ohneText(k), soll);
    assert.match(k.begruendung.join("\n"), /begrenzt durch RAM/); // RAM für 2 Plan-Plätze ist vorab reserviert, CPU gäbe 10
  }
});

test('großer Host, kleine Builds: deutlich mehr Bauplätze', () => {
  const k = schlageKapazitaetVor({ hostRamGb: 64, kerne: 16, bauPeakGb: 2 });
  assert.equal(k.max_bau, 8); // 16 Kerne / 2 je Bau; nach RAM wären es 24
  assert.ok(k.max_bau <= k.max_parallel);
  assert.equal(k.ram_high_bau_gb, 2);
});

test('kleiner Host: ein Bauplatz, Startschwellen unter dem nutzbaren RAM', () => {
  const k = schlageKapazitaetVor({ hostRamGb: 8, kerne: 4, bauPeakGb: 3 });
  const nutzbar = 8 - 4; // Standard-Grundlast max(4, 20 %)
  assert.equal(k.max_bau, 1);
  assert.ok(k.min_ram_gb < nutzbar && k.min_ram_bau_gb < nutzbar, JSON.stringify(ohneText(k)));
  assert.match(k.begruendung.join('\n'), /gedeckelt/);
  const g = schlageKapazitaetVor({ hostRamGb: 8, kerne: 4, bauPeakGb: 3, grundlastGb: 2 });
  assert.ok(g.min_ram_gb < 6 && g.min_ram_bau_gb < 6);
});

const hosts = [2, 4.01, 4.5, 6, 8, 12, 16, 24, 33.07, 48, 64, 128, 256];
const peaks = [0.01, 0.3, 1, 2, 3, 4.4, 7.96, 8, 12, 20];
const kerneListe = [1, 2, 4, 8, 16, 20, 64];

test('Monotonie: mehr Host-RAM nie weniger max_bau, größerer Bau-Peak nie mehr', () => {
  for (const kerne of kerneListe) for (const bauPeakGb of peaks) {
    let vorher = 0;
    for (const hostRamGb of hosts) {
      const m = schlageKapazitaetVor({ hostRamGb, kerne, bauPeakGb }).max_bau;
      assert.ok(m >= vorher, `RAM ${hostRamGb} Kerne ${kerne} Bau ${bauPeakGb}`);
      vorher = m;
    }
  }
  for (const kerne of kerneListe) for (const hostRamGb of hosts) {
    let vorher = Infinity;
    for (const bauPeakGb of peaks) {
      const m = schlageKapazitaetVor({ hostRamGb, kerne, bauPeakGb }).max_bau;
      assert.ok(m <= vorher, `RAM ${hostRamGb} Kerne ${kerne} Bau ${bauPeakGb}`);
      vorher = m;
    }
  }
});

test('Invarianten über viele Eingaben', () => {
  for (const hostRamGb of hosts) for (const kerne of kerneListe) for (const bauPeakGb of peaks) {
    const k = schlageKapazitaetVor({ hostRamGb, kerne, bauPeakGb });
    const f = JSON.stringify({ hostRamGb, kerne, bauPeakGb, ...ohneText(k) });
    for (const v of Object.values(ohneText(k))) assert.ok(v > 0, f);
    assert.ok(Number.isInteger(k.max_parallel) && Number.isInteger(k.max_bau), f);
    assert.ok(k.max_bau <= k.max_parallel && k.max_parallel <= kerne, f);
    assert.ok(k.ram_high_bau_gb >= bauPeakGb - 1e-9, f);
    const nutzbar = hostRamGb - Math.min(Math.max(4, 0.2 * hostRamGb), 0.5 * hostRamGb);
    assert.ok(k.min_ram_gb < nutzbar && k.min_ram_bau_gb < nutzbar, f);
    assert.ok(k.min_ram_gb <= k.min_ram_bau_gb, f);
  }
});

test('ungültige Eingaben werfen mit klarer Meldung', () => {
  const gut = { hostRamGb: 32, kerne: 8, bauPeakGb: 4 };
  assert.throws(() => schlageKapazitaetVor({ ...gut, hostRamGb: 0 }), /hostRamGb muss eine Zahl > 0/);
  assert.throws(() => schlageKapazitaetVor({ ...gut, kerne: -1 }), /kerne/);
  assert.throws(() => schlageKapazitaetVor({ ...gut, bauPeakGb: Number.NaN }), /bauPeakGb.*NaN/);
  assert.throws(() => schlageKapazitaetVor({ ...gut, planPeakGb: 0 }), /planPeakGb/);
  assert.throws(() => schlageKapazitaetVor({ ...gut, grundlastGb: -1 }), /grundlastGb muss eine Zahl ≥ 0/);
  assert.throws(() => schlageKapazitaetVor({ ...gut, grundlastGb: 32 }), /Grundlast/);
  assert.throws(() => schlageKapazitaetVor({ ...gut, kerne: 0.5 }), /mindestens 1/);
  assert.throws(() => schlageKapazitaetVor({ ...gut, hostRamGb: 1.5 }), /nur 0.8 GB nutzbar/); // Host zu klein für einen Vorschlag
});

test('bauPeakAusHistorie: p90 nur aus Bau-Zeilen mit Wert > 0, kaputte und null-Zeilen übersprungen', () => {
  const z = (o: object) => JSON.stringify(o);
  const zeilen = [
    z({ phase: 'plan', ram_peak_gb: 50 }),
    z({ phase: 'bau', ram_peak_gb: null }),
    z({ phase: 'bau' }),
    z({ phase: 'bau', ram_peak_gb: 0 }),
    z({ phase: 'bau', ram_peak_gb: '9' }),
    '{kaputt', '', 'null',
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((r) => z({ phase: 'bau', ram_peak_gb: r })),
  ];
  assert.deepEqual(bauPeakAusHistorie(zeilen), { p90Gb: 9, anzahl: 10 }); // Rang ceil(0,9·10) = 9
  assert.deepEqual(bauPeakAusHistorie([z({ phase: 'bau', ram_peak_gb: 7.5 }), z({ phase: 'bau', ram_peak_gb: 6 }), z({ phase: 'bau', ram_peak_gb: 8.2 })]), { p90Gb: 8.2, anzahl: 3 });
  assert.equal(bauPeakAusHistorie([z({ phase: 'bau', ram_peak_gb: 5 }), z({ phase: 'bau', ram_peak_gb: null }), z({ phase: 'bau', ram_peak_gb: 6 })]), null);
  assert.equal(bauPeakAusHistorie([]), null);
});

test('liesHost: MemTotal und MemAvailable in dezimalen GB', () => {
  const h = liesHost('MemTotal:       32292384 kB\nMemFree:         3650640 kB\nMemAvailable:   10254092 kB\n', 20);
  assert.equal(h.kerne, 20);
  assert.ok(Math.abs(h.hostRamGb - 33.067) < 0.001, String(h.hostRamGb));
  assert.ok(Math.abs(h.verfuegbarGb - 10.500) < 0.001, String(h.verfuegbarGb));
  assert.throws(() => liesHost('MemFree: 1 kB\n', 4), /MemTotal fehlt/);
});
