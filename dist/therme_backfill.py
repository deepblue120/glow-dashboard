#!/usr/bin/env python3
"""Schreibt die Historie von sensor.therme_betriebsart nachträglich in die
Home-Assistant-SQLite-Datenbank (aus Leistung + Brauchwassertemperatur).

Ablauf:
  1. sensor.therme_betriebsart (siehe therme-betriebsart.yaml) einrichten und HA neu starten,
     bis der Sensor einmal einen Zustand aufgezeichnet hat.
  2. In configuration.yaml  recorder: purge_keep_days: 90  (mindestens bis zum Startdatum!)
     setzen – sonst löscht der nächtliche Purge die nachgeschriebenen Zeilen wieder.
  3. Skript im Trockenlauf starten (liest nur, geht auch bei laufendem Home Assistant), Ausgabe prüfen:
         python3 therme_backfill.py --db /config/home-assistant_v2.db --since 2026-10-01
  4. Mit --apply wirklich schreiben (legt vorher eine Sicherung <db>.bak-<zeit> an).
  5. Fertig. (Sicherer: Core vorher stoppen, geht aber nicht über das Web-Terminal. SSH-Port nötig.)

Datenquellen:
  - Rohdaten (states): 5-Minuten-Raster, solange sie noch nicht gepurgt sind (Standard: 10 Tage).
  - Ältere Zeit: Langzeitstatistik (Stundenwerte mean/min/max), nur Schätzung:
      Ø-Leistung <= Standby-Schwelle -> standby; sonst Brauchwasser-Spanne (max-min) >= 3 K -> warmwasser,
      sonst heizbetrieb. Voraussetzung: beide Sensoren haben eine state_class (Langzeitstatistik).
Nur Python-Standardbibliothek.
"""
import argparse, bisect, datetime as dt, shutil, sqlite3, sys, time

STEP = 300


def num(s):
    try:
        v = float(s)
        return v if v == v else None
    except (TypeError, ValueError):
        return None


def classify_power(p, standby_w):
    if p is None:
        return None
    if p < 1:
        return "aus"
    return "standby" if p <= standby_w else "aktiv"


def meta_id(con, entity):
    r = con.execute("select metadata_id from states_meta where entity_id=?", (entity,)).fetchone()
    return r[0] if r else None


def raw_series(con, mid, t0):
    rows = con.execute(
        "select last_updated_ts, state from states where metadata_id=? and last_updated_ts>=? "
        "order by last_updated_ts", (mid, t0 - 3600)).fetchall()
    ts = [r[0] for r in rows]
    vs = [num(r[1]) for r in rows]
    return ts, vs


def at(ts, vs, t):
    i = bisect.bisect_right(ts, t) - 1
    return vs[i] if i >= 0 else None


def stats_hours(con, entity, t0, t1):
    m = con.execute("select id from statistics_meta where statistic_id=?", (entity,)).fetchone()
    if not m:
        return {}
    rows = con.execute(
        "select start_ts, mean, min, max from statistics where metadata_id=? and start_ts>=? and start_ts<? "
        "order by start_ts", (m[0], t0, t1)).fetchall()
    return {r[0]: r[1:] for r in rows}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True)
    ap.add_argument("--since", required=True, help="YYYY-MM-DD (lokale Zeit)")
    ap.add_argument("--entity", default="sensor.therme_betriebsart")
    ap.add_argument("--power", default="sensor.brennwerttherme_switch_0_power")
    ap.add_argument("--dhw", default="sensor.shellyplus1pm_d48afc779fe0_temperature")
    ap.add_argument("--standby-w", type=float, default=20)
    ap.add_argument("--rise", type=float, default=0.3, help="K pro 5 min = Warmwasser")
    ap.add_argument("--hour-range", type=float, default=3.0, help="K Spanne/Stunde = Warmwasser (nur Statistik)")
    ap.add_argument("--apply", action="store_true")
    a = ap.parse_args()

    t_since = dt.datetime.strptime(a.since, "%Y-%m-%d").timestamp()
    con = sqlite3.connect(a.db, timeout=120)  # wartet auf Schreibpausen des Recorders
    cols = [r[1] for r in con.execute("pragma table_info(states)")]
    if "last_updated_ts" not in cols or "metadata_id" not in cols:
        sys.exit("Datenbankschema zu alt (benötigt Home Assistant >= 2023.4).")

    mt = meta_id(con, a.entity)
    mp, md = meta_id(con, a.power), meta_id(con, a.dhw)
    if mt is None:
        sys.exit(f"{a.entity} ist noch nicht in der Datenbank. Sensor anlegen, HA neu starten, einmal Zustand aufzeichnen lassen.")
    if mp is None or md is None:
        sys.exit("Leistungs- oder Brauchwassersensor nicht in der Datenbank gefunden.")

    first_t = con.execute("select min(last_updated_ts) from states where metadata_id=?", (mt,)).fetchone()[0]
    t_end = first_t if first_t else time.time()
    if t_end <= t_since:
        sys.exit("Der Sensor hat schon Daten ab dem Startdatum – nichts nachzuschreiben.")

    pt, pv = raw_series(con, mp, t_since)
    dtm, dv = raw_series(con, md, t_since)
    raw0 = con.execute("select min(last_updated_ts) from states where metadata_id=?", (mp,)).fetchone()[0]
    raw_from = max(t_since, raw0 or t_end)
    print(f"Rohdaten ab {dt.datetime.fromtimestamp(raw_from)}; Statistik für {dt.datetime.fromtimestamp(t_since)} bis dahin.")

    out = []  # (ts, state)
    # 1) Statistik (stündlich)
    hp = stats_hours(con, a.power, t_since, raw_from)
    hd = stats_hours(con, a.dhw, t_since, raw_from)
    t = int(t_since // 3600 * 3600)
    n_stat = 0
    while t < raw_from:
        p = hp.get(t)
        if p and p[0] is not None:
            c = classify_power(p[0], a.standby_w)
            if c == "aktiv":
                d = hd.get(t)
                rng = (d[2] - d[1]) if d and d[1] is not None and d[2] is not None else 0
                c = "warmwasser" if rng >= a.hour_range else "heizbetrieb"
            out.append((float(t), c)); n_stat += 1
        t += 3600
    # 2) Rohdaten (5 min)
    n_raw = 0
    t = raw_from
    while t < t_end:
        c = classify_power(at(pt, pv, t), a.standby_w)
        if c is not None:
            if c == "aktiv":
                d1, d0 = at(dtm, dv, t), at(dtm, dv, t - STEP)
                c = "warmwasser" if (d1 is not None and d0 is not None and d1 - d0 >= a.rise) else "heizbetrieb"
            out.append((t, c)); n_raw += 1
        t += STEP
    # komprimieren
    rows, last = [], None
    for ts, s in out:
        if s != last:
            rows.append((ts, s)); last = s
    print(f"{n_stat} Stundenwerte (Statistik) + {n_raw} 5-Minuten-Werte -> {len(rows)} Zustandswechsel")
    cnt = {}
    for i, (ts, s) in enumerate(rows):
        nxt = rows[i + 1][0] if i + 1 < len(rows) else t_end
        cnt[s] = cnt.get(s, 0) + (nxt - ts)
    for s, sec in sorted(cnt.items()):
        print(f"  {s:12s} {sec/3600:8.1f} h")
    if not rows:
        sys.exit("Keine Daten gefunden.")
    if not a.apply:
        print("Trockenlauf – nichts geschrieben. Mit --apply schreiben (HA vorher stoppen!).")
        return

    bak = f"{a.db}.bak-{time.strftime('%Y%m%d-%H%M%S')}"
    src = sqlite3.connect(a.db); dst = sqlite3.connect(bak); src.backup(dst); dst.close(); src.close()
    print("Sicherung:", bak)
    attr = con.execute("select attributes_id from states where metadata_id=? order by last_updated_ts limit 1", (mt,)).fetchone()
    attr_id = attr[0] if attr else None
    con.isolation_level = None
    con.execute("begin immediate")
    for ts, s in rows:
        d = {"metadata_id": mt, "state": s, "last_updated_ts": ts, "last_changed_ts": ts,
             "last_reported_ts": ts, "attributes_id": attr_id, "origin_idx": 0}
        d = {k: v for k, v in d.items() if k in cols}
        con.execute(f"insert into states ({','.join(d)}) values ({','.join('?'*len(d))})", list(d.values()))
    con.execute("commit")
    print(f"{len(rows)} Zeilen geschrieben. Falls Home Assistant gestoppt war: jetzt starten.")


if __name__ == "__main__":
    main()
