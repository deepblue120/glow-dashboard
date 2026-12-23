/*
 * mg-climate-dashboard.js
 * Ablage:    /config/www/glow-dashboard/mg-climate-dashboard.js
 * Ressource: /local/glow-dashboard/mg-climate-dashboard.js?v=13  (Typ: JavaScript)
 * YAML:      type: custom:mg-climate-dashboard
 *
 * Reiter „Analyse“ (inspiriert von weskona/climate-assistant, komplett eigene Umsetzung):
 *   Zentralheizung (nur Anzeige) · Räume: kommt die Wärme an? · Geräteverlauf · Lernen & Backup · Haus-Temperaturverlauf
 */

window.customCards = window.customCards || [];
const VERSION = "3.1.0";
const FONT_FILE = "/local/glow-dashboard/Outfit.woff2";   // Schrift „Outfit“ (SIL OFL 1.1) liegt lokal neben den Karten

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const de = (v, d = 1) => Number(v).toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d });
const isObj = (o) => o && typeof o === "object" && !Array.isArray(o);
const merge = (a, b) => {
  const out = { ...a };
  for (const k of Object.keys(b || {})) out[k] = isObj(a?.[k]) && isObj(b[k]) ? merge(a[k], b[k]) : b[k];
  return out;
};
const icon = (i, cls = "") => `<ha-icon class="${cls}" icon="${esc(i)}"></ha-icon>`;
const OFFLINE = ["unavailable", "unknown"];
const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const fmtDur = (min) => { const m = Math.round(min); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min` : `${m} min`; };
const isoWeek = (d) => { const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7)); return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7); };
const statT = (s) => (typeof s.start === "number" ? (s.start > 1e11 ? s.start / 1000 : s.start) : Date.parse(s.start) / 1000);
const hhmm = (t) => new Date(t * 1000).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });

/* ---------- Verlaufsdaten (history/history_during_period) ---------- */
const tsOf = (e) => { const v = e.lu ?? e.lc ?? e.last_updated ?? e.last_changed; return typeof v === "number" ? v : Date.parse(v) / 1000; };
const attrOf = (e, k) => (e.a ?? e.attributes)?.[k];
const numSeries = (list, attr) => (list || []).map((e) => {
  const v = parseFloat(attr ? attrOf(e, attr) : (e.s ?? e.state));
  return isNaN(v) ? null : [tsOf(e), v];
}).filter(Boolean).sort((a, b) => a[0] - b[0]);
const attrSeries = (list, attr) => (list || []).map((e) => [tsOf(e), attrOf(e, attr)]).filter((x) => x[1] != null).sort((a, b) => a[0] - b[0]);
const strSeries = (list) => (list || []).map((e) => [tsOf(e), e.s ?? e.state]).sort((a, b) => a[0] - b[0]);
// Treppenwerte auf n+1 gleichmäßige Zeitpunkte abtasten
const sample = (series, t0, t1, n) => {
  const out = []; let i = 0, last = null;
  for (let k = 0; k <= n; k++) {
    const t = t0 + (t1 - t0) * k / n;
    while (i < series.length && series[i][0] <= t) { last = series[i][1]; i++; }
    out.push(last);
  }
  return out;
};
const avgBins = (arrs) => (arrs[0] || []).map((_, k) => { const v = arrs.map((a) => a[k]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; });
const toPts = (vals, t0, t1) => vals.map((v, k) => (v == null ? null : [t0 + (t1 - t0) * k / (vals.length - 1), v]));

const DEFAULT = {
  title: "Klima & Heizung",
  fit_screen: true,
  tilt_threshold: 1,          // Rotation > Wert = gekippt
  burn_threshold: 15,         // Therme-Leistung > W = brennt
  full_valve: 90,             // Ventil ab x % = „voll offen“ (Wärme-Check)
  short_gap: 1,               // ab x K unter Soll = „zu kalt“ (Wärme-Check)
  therme_show: "none",       // Therme-Kachel auf den Etagen-Reitern: "none" (aus), "floors", "all" (nur Reiter Alle) oder "both"
  // outdoor: "sensor.…"     // Außentemperatur für die Analyse (sonst Therme-Wert mit key: outdoor)
  open_valve: 5,              // Ventil ab x % = „geöffnet“ (Heizzeiten)
  short_minutes: 60,          // so lange am Stück „Ventil auf + zu kalt“, bevor „Wärme kommt nicht an“ gemeldet wird
  // Optional pro Raum: valve: "sensor.…" (Ventilstellung in %). Sonst Attribute valve_position / pi_heating_demand; ohne Wert gilt hvac_action „heating“ als „Ventil auf“.
  floors: [
    { name: "Erdgeschoss", short: "EG", icon: "mdi:home-floor-0", rooms: [
      { name: "WZ Tür", climate: "climate.heizung_wohn_tur_thermostat", temp: "sensor.temperatur_wohnzimmer_temperature", humidity: "sensor.temperatur_wohnzimmer_humidity",
        windows: [{ contact: "binary_sensor.tur_wohnzimmer_window", tilt: "sensor.tur_wohnzimmer_rotation" }] },
      { name: "WZ Fenster", climate: "climate.heizung_wohn_fenster_thermostat", temp: "sensor.temperatur_wohnzimmer_temperature", humidity: "sensor.temperatur_wohnzimmer_humidity" },
      { name: "Gäste WC", climate: "climate.heizung_gaste_wc_thermostat", temp: "sensor.temperatur_gaste_wc_temperature", humidity: "sensor.temperatur_gaste_wc_humidity",
        windows: [{ contact: "binary_sensor.fenster_gaste_wc_window", tilt: "sensor.fenster_gaste_wc_rotation" }] },
      { name: "Küche", climate: "climate.heizung_kuche_thermostat", temp: "sensor.kuche_temperature", humidity: "sensor.kuche_humidity",
        windows: [{ contact: "binary_sensor.fenster_kuche_window", tilt: "sensor.fenster_kuche_rotation" }] },
      { name: "Flur", climate: "climate.flur_heizung_thermostat", temp: "sensor.temperatur_gaste_wc_temperature", humidity: "sensor.temperatur_gaste_wc_humidity",
        windows: [{ contact: "binary_sensor.haustur_window" }] },
    ] },
    { name: "Obergeschoss", short: "1.OG", icon: "mdi:home-floor-1", rooms: [
      { name: "Bad 1.OG", climate: "climate.heizung_bad_1_og", temp: "sensor.temperatur_bad_temperatur", humidity: "sensor.temperatur_bad_luftfeuchtigkeit",
        windows: [{ contact: "binary_sensor.fenster_bad_1_og_window", tilt: "sensor.fenster_bad_1_og_rotation" }] },
      { name: "Büro", climate: "climate.heizung_buro_thermostat", temp: "sensor.temperatur_az_temperature", humidity: "sensor.temperatur_az_humidity",
        windows: [{ contact: "binary_sensor.fenster_arbeitszimmer_window", tilt: "sensor.fenster_arbeitszimmer_rotation" }] },
    ] },
    { name: "Dachgeschoss", short: "DG", icon: "mdi:home-floor-2", rooms: [
      { name: "Bad Kinder", climate: "climate.heizung_bad_kinder", temp: "sensor.temperatur_bad_kinder_temperatur", humidity: "sensor.temperatur_bad_kinder_luftfeuchtigkeit",
        windows: [{ contact: "binary_sensor.fenster_bad_kinder_window", tilt: "sensor.fenster_bad_kinder_rotation" }],
        extra: { name: "Bodenheizung", icon: "mdi:heating-coil", entity: "switch.bad_kinder_bodenheizung_switch_1", power: "sensor.bad_kinder_bodenheizung_switch_1_power", threshold: 2, color_on: "#f87171", idle_color: "#34d399" } },
      { name: "Lena", climate: "climate.heizung_lena_thermostat", temp: "sensor.temperatur_lena_temperature", humidity: "sensor.temperatur_lena_humidity",
        windows: [{ contact: "binary_sensor.fenster_lena_window", tilt: "sensor.fenster_lena_rotation" }] },
      { name: "Klima Lena", climate: "climate.daikin_lena_mqtt_hvac", temp: "sensor.temperatur_lena_temperature", humidity: "sensor.temperatur_lena_humidity",
        windows: [{ contact: "binary_sensor.fenster_lena_window", tilt: "sensor.fenster_lena_rotation" }] },
      { name: "Tom", climate: "climate.heizung_tom_thermostat", temp: "sensor.temperatur_tom_temperatur", humidity: "sensor.temperatur_tom_luftfeuchtigkeit",
        windows: [{ contact: "binary_sensor.fenster_tom_rechts", name: "rechts" }, { contact: "binary_sensor.fenster_tom_links", name: "links" }] },
      { name: "Klima Tom", climate: "climate.daikin_tom_mqtt_hvac", temp: "sensor.temperatur_tom_temperatur", humidity: "sensor.temperatur_tom_luftfeuchtigkeit",
        windows: [{ contact: "binary_sensor.fenster_tom_rechts", name: "rechts" }, { contact: "binary_sensor.fenster_tom_links", name: "links" }] },
    ] },
    { name: "Keller", short: "Keller", icon: "mdi:home-floor-negative-1", rooms: [
      { name: "Treppenhaus", climate: "climate.shellytrv_b4e3f9d9cf3f", temp: "sensor.temperatur_vorratsraum_temperatur", humidity: "sensor.temperatur_vorratsraum_luftfeuchtigkeit",
        windows: [{ contact: "binary_sensor.fenster_keller_window", tilt: "sensor.fenster_keller_rotation" }] },
      { name: "Luftentfeuchter", type: "dehumidifier", power: "sensor.luftentfeuchter_keller_power", threshold: 3,
        temp: "sensor.ht_keller_temperatur_keller", humidity: "sensor.ht_keller_luftfeuchtigkeit_keller",
        windows: [{ contact: "binary_sensor.fenster_keller_window" }] },
    ] },
  ],
  therme: {
    name: "Therme",
    power: "sensor.brennwerttherme_switch_0_power",
    mode: "select.gasverbrauch_modus_therme",
    winter: "input_boolean.therme_wintermodus",
    condense_below: 55,         // Rücklauf unter diesem Wert = Brennwertnutzung möglich (°C)
    dhw_rise: 1.5,              // Speichertemperatur steigt im Brennerlauf um ≥ x K = Warmwasser-Lauf
    room_ref: 20,               // Raum-Bezugstemperatur für die Heizkurven-Faustformel (°C)
    // key: flow / ret / outdoor werden für die Analyse (Verlauf, Spreizung) verwendet
    values: [
      { name: "Vorlauf",     key: "flow",    entity: "sensor.temperatur_heizung_vorlauf_temperature",  icon: "mdi:thermometer-chevron-up",   color: "#f87171" },
      { name: "Rücklauf",    key: "ret",     entity: "sensor.temperatur_heizung_nachlauf_temperature", icon: "mdi:thermometer-chevron-down", color: "#fdba74" },
      { name: "Wasser",      key: "dhw", entity: "sensor.shellyplus1pm_d48afc779fe0_temperature",  icon: "mdi:water-thermometer",        color: "#60a5fa" },
      { name: "Garten",      key: "outdoor", entity: "sensor.temperatursensor_garten_temperature",     icon: "mdi:sun-thermometer",          color: "#f7b733" },
      { name: "Sollvorlauf", key: "soll", entity: "input_number.therme_einstellung_vorlauf",        icon: "mdi:thermometer-check",        color: "#34d399" },
      { name: "Heizkurve",   key: "curve", entity: "input_number.therme_einstellung_kurve",          icon: "mdi:chart-bell-curve-cumulative", color: "#34d399", unit: "" },
      { name: "Fühler",      entity: "sensor.temperatur_fuhler_therme_temperatur",     icon: "mdi:thermometer-lines",        color: "#34d399" },
    ],
  },
};

const KIND = {
  heat: { t: "Heizt",           c: "#f87171" },
  cool: { t: "Kühlt",           c: "#38bdf8" },
  dry:  { t: "Entfeuchtet",     c: "#a78bfa" },
  fan:  { t: "Lüftet",          c: "#94a3b8" },
  idle: { t: "Bereit",          c: "#fb923c" },
  off:  { t: "Aus",             c: "#8b91a1" },
  na:   { t: "Nicht verfügbar", c: "#f87171" },
};

const STYLE = `
:host{
  --bg:#0b0d12; --line:rgba(255,255,255,.065); --tile:rgba(255,255,255,.032); --tileb:rgba(255,255,255,.07);
  --text:#f3f5f9; --muted:#8b91a1; --dim:#5d6373;
  --gold:#f7b733; --cyan:#38bdf8; --green:#34d399; --violet:#a78bfa; --orange:#fb923c; --red:#f87171; --blue:#60a5fa;
  display:block; container-type:inline-size;
  font-family:'Outfit','Plus Jakarta Sans','Segoe UI',system-ui,sans-serif; color:var(--text);
  -webkit-font-smoothing:antialiased;
}
*{box-sizing:border-box}
button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;text-align:left;touch-action:manipulation}
button:focus-visible{outline:2px solid var(--cyan);outline-offset:2px}
ha-icon{--mdc-icon-size:22px;display:inline-flex}
.wrap{background:var(--bg);padding:18px 22px 24px;min-height:100%;position:relative}
.wrap.fit{height:var(--fit-h);min-height:0;display:flex;flex-direction:column;overflow:hidden;padding-top:12px;padding-bottom:14px}
.wrap.fit .body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.15) transparent;padding-right:4px;margin-right:-6px}
.wrap.fit .head{flex:none}

.head{display:flex;align-items:center;gap:14px;margin:0 2px 16px;flex-wrap:wrap}
.tabs{display:flex;gap:4px;background:rgba(255,255,255,.03);border:1px solid var(--line);border-radius:18px;padding:4px;flex-wrap:wrap}
.tab{position:relative;height:40px;padding:0 16px 0 13px;border-radius:14px;display:flex;align-items:center;gap:8px;font-size:15px;font-weight:600;color:var(--muted);white-space:nowrap}
.tab ha-icon{--mdc-icon-size:18px}
.tab:hover{color:var(--text)}
.tab.sel{background:rgba(255,255,255,.08);color:var(--text)}
.tab.sel ha-icon{color:var(--gold)}
.tdot{position:absolute;top:8px;right:7px;width:6px;height:6px;border-radius:50%;background:var(--red);box-shadow:0 0 8px var(--red)}
.sum{display:flex;gap:8px;flex-wrap:wrap;margin-left:auto}
.sumchip{display:inline-flex;align-items:center;gap:7px;padding:6px 13px;border-radius:14px;background:color-mix(in srgb,var(--c) 10%,transparent);border:1px solid color-mix(in srgb,var(--c) 25%,transparent);font-size:14px;font-weight:600;color:var(--c)}
.sumchip ha-icon{--mdc-icon-size:16px}

.floor,.thermerow{margin-bottom:22px}
.fl{display:flex;align-items:center;gap:10px;margin:0 4px 12px;font-size:14px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}
.fl ha-icon{--mdc-icon-size:18px;color:var(--dim)}
.fl::after{content:"";flex:1;height:1px;background:var(--line);margin-left:6px}
.rgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(400px,1fr));gap:16px}

/* Kachel */
.rt{container-type:inline-size;border-radius:26px;background:linear-gradient(180deg,#161920,#12151b);border:1px solid var(--line);padding:16px;display:flex;flex-direction:column;gap:12px;cursor:pointer;min-width:0;transition:border-color .25s,box-shadow .25s}
.rt:hover{border-color:rgba(255,255,255,.12)}
.rt.heat,.rt.cool,.rt.dry{background:linear-gradient(160deg,color-mix(in srgb,var(--a) 20%,transparent),color-mix(in srgb,var(--a) 4%,#12151b)),#12151b;border-color:color-mix(in srgb,var(--a) 60%,transparent);box-shadow:0 0 22px color-mix(in srgb,var(--a) 12%,transparent)}
.rt.idle{border-color:color-mix(in srgb,var(--a) 30%,transparent)}
.rt.na{border-style:dashed;border-color:rgba(248,113,113,.35)}
.rt.warnb{border-color:var(--red);box-shadow:0 0 24px rgba(248,113,113,.2)}
.rtop{display:flex;align-items:center;gap:14px;min-width:0}
.rico{width:52px;height:52px;border-radius:17px;background:rgba(255,255,255,.05);display:grid;place-items:center;color:var(--dim);flex:none}
.rico ha-icon{--mdc-icon-size:28px}
.rt.heat .rico,.rt.cool .rico,.rt.dry .rico{background:var(--a);color:#0f1116;box-shadow:0 0 18px color-mix(in srgb,var(--a) 55%,transparent)}
.rt.idle .rico{color:var(--a);background:color-mix(in srgb,var(--a) 12%,transparent)}
.rtx{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.rname{font-size:18px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rsub{font-size:13.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
.rt.heat .rsub,.rt.cool .rsub,.rt.dry .rsub{color:var(--a);font-weight:600}
.rsub.warn{color:var(--red)!important;font-weight:700}
.tgt{display:flex;align-items:center;gap:2px;background:rgba(255,255,255,.04);border:1px solid var(--line);border-radius:14px;padding:3px;flex:none}
.tb{width:34px;height:34px;border-radius:11px;display:grid;place-items:center;font-size:20px;font-weight:500;color:var(--muted);text-align:center}
.tb:hover{background:rgba(255,255,255,.07);color:var(--text)}
.tv{min-width:50px;text-align:center;font-size:18px;font-weight:700;font-variant-numeric:tabular-nums}
.chips{display:flex;gap:8px;flex-wrap:wrap}
.chip{display:inline-flex;align-items:center;gap:6px;padding:6px 11px;border-radius:12px;background:rgba(255,255,255,.045);font-size:13.5px;font-weight:600;color:var(--text);font-variant-numeric:tabular-nums}
.chip ha-icon{--mdc-icon-size:16px;color:var(--cc)}
.chip.w{color:var(--cc);background:color-mix(in srgb,var(--cc) 11%,transparent)}
.chip .wn{color:var(--muted);font-weight:500}
.rx{display:flex;align-items:center;gap:10px;padding:9px 12px;border-radius:14px;background:rgba(255,255,255,.035);border:1px solid var(--line);font-size:14px;font-weight:600;color:var(--muted)}
.rx ha-icon{--mdc-icon-size:18px}
.rx b{margin-left:auto;color:var(--text);font-variant-numeric:tabular-nums}
.rx.on{--rc:var(--orange);color:var(--rc);border-color:color-mix(in srgb,var(--rc) 35%,transparent);background:color-mix(in srgb,var(--rc) 9%,transparent)}

/* Therme */
.rt.therme{grid-column:1 / -1;cursor:default}
.rt.therme.burn{background:radial-gradient(110% 60% at 50% 0%,rgba(248,113,113,.16),transparent 60%),linear-gradient(180deg,#171a20,#12151b);border-color:rgba(248,113,113,.5)}
.rt.therme.burn .rico{background:var(--red);color:#0f1116;box-shadow:0 0 18px rgba(248,113,113,.55)}
.rt.therme.burn .rsub{color:var(--red);font-weight:600}
.mode{display:inline-flex;align-items:center;gap:8px;padding:9px 16px;border-radius:16px;font-size:15px;font-weight:600;color:var(--cc);background:color-mix(in srgb,var(--cc) 10%,transparent);border:1px solid color-mix(in srgb,var(--cc) 28%,transparent);flex:none}
.mode ha-icon{--mdc-icon-size:18px}
.tvals{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px}
.tval{display:flex;flex-direction:column;align-items:center;gap:3px;padding:10px 4px;border-radius:16px;background:var(--tile);border:1px solid var(--tileb);min-width:0;text-align:center}
.tval ha-icon{--mdc-icon-size:20px;color:var(--cc)}
.tval b{font-size:17px;font-weight:700;font-variant-numeric:tabular-nums}
.tval b small{font-size:11px;color:var(--muted);font-weight:500;margin-left:1px}
.tval span{font-size:11.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}

/* Analyse */
.rt.ana{grid-column:1 / -1;cursor:default}
.rt.ana:hover{border-color:var(--line)}
.cwrap{display:flex;flex-direction:column;gap:8px}
.crow{display:flex;align-items:center;gap:12px;padding:10px 14px;border-radius:14px;background:var(--tile);border:1px solid var(--tileb);width:100%}
.crow:hover{border-color:rgba(255,255,255,.14)}
.crow .dot{width:10px;height:10px;border-radius:50%;background:var(--cc);box-shadow:0 0 8px var(--cc);flex:none}
.crow.verdict{border-color:color-mix(in srgb,var(--cc) 40%,transparent);background:color-mix(in srgb,var(--cc) 8%,transparent)}
.crow.verdict .cn{font-size:16px}
.crow .cn{font-weight:600;font-size:15.5px;min-width:110px}
.crow .cs{font-size:13.5px;color:var(--cc);font-weight:600;flex:1;min-width:0}
.crow .cm{font-size:13px;color:var(--muted);font-variant-numeric:tabular-nums;text-align:right}
.crow ha-icon{--mdc-icon-size:18px;color:var(--dim)}
.chist{padding:8px 6px 4px;border-radius:14px;background:rgba(255,255,255,.02);border:1px solid var(--line)}
svg.chart{width:100%;height:auto;display:block}
svg.chart .ax{fill:var(--dim);font-size:10px;font-family:inherit}
svg.chart .rl{fill:var(--text);font-size:11.5px;font-family:inherit;font-weight:600}
svg.chart .gl{stroke:var(--line);stroke-width:1}
.pbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:space-between}
.pseg,.pnav{display:flex;align-items:center;gap:4px;background:rgba(255,255,255,.03);border:1px solid var(--line);border-radius:14px;padding:3px}
.pb{height:32px;padding:0 12px;border-radius:11px;font-size:13.5px;font-weight:600;color:var(--muted);display:inline-flex;align-items:center;justify-content:center;text-align:center}
.pb:hover:not(:disabled){background:rgba(255,255,255,.07);color:var(--text)}
.pb.sel{background:rgba(255,255,255,.09);color:var(--text)}
.pb:disabled{opacity:.35;cursor:default}
.plabel{min-width:150px;text-align:center;font-size:14px;font-weight:600;padding:0 6px}
.legend{display:flex;gap:16px;flex-wrap:wrap;font-size:12.5px;color:var(--muted);margin:4px 6px 2px}
.legend i{display:inline-block;width:12px;height:3px;border-radius:2px;background:var(--cc);margin-right:6px;vertical-align:middle}
.empty{padding:18px;text-align:center;color:var(--muted);font-size:13.5px}
.note{font-size:14px;color:var(--muted);line-height:1.5;padding:2px 4px}
.note b{color:var(--text);font-weight:600}
.note.warnn{color:var(--orange)}
.note.bad{color:var(--red)}
.note.good{color:var(--green)}
.acts{display:flex;gap:8px;flex-wrap:wrap}
.btn{display:inline-flex;align-items:center;gap:8px;padding:9px 16px;border-radius:14px;font-size:14px;font-weight:600;background:rgba(255,255,255,.05);border:1px solid var(--line);color:var(--text)}
.btn:hover{background:rgba(255,255,255,.09)}
.btn ha-icon{--mdc-icon-size:18px}

@container (max-width:720px){
  .wrap{padding:12px}
  .rgrid{grid-template-columns:1fr;gap:12px}
  .sum{margin-left:0}
  .tabs{width:100%;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none}
  .tab{padding:0 12px 0 10px}
  .crow{flex-wrap:wrap;row-gap:4px}
  .crow .cm{text-align:left;flex-basis:100%}
}
`;

class MgClimateDashboard extends HTMLElement {
  static getStubConfig() { return {}; }
  getCardSize() { return 12; }

  constructor() {
    super();
    this._hc = new Map();      // Verlaufs-Cache
    this._hp = { mode: "24h", off: 0 };   // Zeitraum des Haus-Temperaturverlaufs
    this._vp = { mode: "24h", off: 0 };   // Zeitraum der Heizzeiten (Ventile)
    this._hrev = 0;            // zählt eintreffende Verlaufsdaten (für die Render-Signatur)
    this._open = new Set();    // aufgeklappte Räume (Geräteverlauf)
    this._learn = {};          // gelernte Nachheizdauern je Raum (Minuten)
    this._lrev = 0;
    this._ep = {};             // laufende Aufheiz-Episoden
    this._pg = {};             // letzte Abweichung je Raum
    this._ss = {};             // Beginn der aktuellen „Ventil auf + zu kalt“-Phase je Raum (ms)
  }

  setConfig(config) {
    const c = merge(DEFAULT, config || {});
    if (config?.floors) c.floors = config.floors;
    this._config = c;
    this._pending = {};
    this._sig = null;
    if (this._floor == null) this._floor = "all";   // immer „Alle“
    if (this._hass) this._render(true);
  }

  set hass(h) {
    this._hass = h;
    if (!this.shadowRoot) {
      this.attachShadow({ mode: "open" });
      this.shadowRoot.addEventListener("click", (e) => this._click(e));
      // @font-face wirkt nicht im Shadow DOM, deshalb einmalig in den Seitenkopf. Ist „Outfit“ von einer anderen Karte schon eingebunden, entfällt das.
      const font = this._config?.font_url || FONT_FILE;
      if (font && !["mg-car-font", "mg-tablet-font", "glow-energy-font", "mg-rooms-font", "mg-climate-font"].some((id) => document.getElementById(id))) {
        const f = document.createElement("style"); f.id = "mg-climate-font";
        f.textContent = `@font-face{font-family:"Outfit";font-style:normal;font-display:swap;font-weight:100 900;src:url("${font}") format("woff2")}`;
        document.head.appendChild(f);
      }
    }
    this._loadLearn();
    this._track();
    this._render();
  }

  connectedCallback() {
    if (!this._onResize) {
      this._onResize = () => { cancelAnimationFrame(this._fitRaf); this._fitRaf = requestAnimationFrame(() => this._fit()); };
      this._lastW = 0;
      this._ro = new ResizeObserver(() => {
        const w = Math.round(this.clientWidth);
        if (w === this._lastW) return;      // Höhenänderungen ignorieren, sonst entsteht eine Schleife
        this._lastW = w; this._onResize();
        if (this._floor === "ana") this._render(true);   // Diagrammbreite an die Karte anpassen
      });
    }
    window.addEventListener("resize", this._onResize);
    this._ro.observe(this);
    this._onResize();
    // erneutes Aufrufen oder Seitenwechsel: wieder Reiter „Alle“ (auch wenn die Ansicht im Hintergrund stehen bleibt)
    if (!this._onNav) this._onNav = () => { if (this._floor !== "all") { this._floor = "all"; this._resetScroll = true; this._render(true); } };
    window.addEventListener("location-changed", this._onNav);
    window.addEventListener("popstate", this._onNav);
    if (this._floor !== "all") { this._floor = "all"; this._resetScroll = true; }
    this._sig = null;
    if (this._hass) this._render(true);
  }
  disconnectedCallback() {
    if (this._onResize) { window.removeEventListener("resize", this._onResize); this._ro.disconnect(); }
    window.removeEventListener("location-changed", this._onNav);
    window.removeEventListener("popstate", this._onNav);
    clearTimeout(this._rT); this._rT = null;
  }

  _scrollParent() {
    let n = this;
    while (n) {
      n = n.assignedSlot || n.parentNode || n.host;
      if (n && n.nodeType === 1) { const o = getComputedStyle(n).overflowY; if (o === "auto" || o === "scroll") return n; }
    }
    return null;
  }

  _fit() {
    const wrap = this.shadowRoot?.querySelector(".wrap");
    if (!wrap) return;
    const on = this._config?.fit_screen !== false && this.clientWidth > 1180;
    if (!on) { wrap.classList.remove("fit"); return; }
    const sp = this._scrollParent();
    // Position unabhängig vom aktuellen Scrollstand: Abstand zum Anfang des Scroll-Inhalts
    const top = this.getBoundingClientRect().top + (sp ? sp.scrollTop : window.scrollY);
    const h = Math.max(560, Math.floor(window.innerHeight - top));
    if (Math.abs(h - (this._fitH || 0)) < 2) { wrap.classList.add("fit"); return; }   // nur bei echter Änderung
    this._fitH = h;
    wrap.style.setProperty("--fit-h", h + "px");
    wrap.classList.add("fit");
  }

  _st(id) { return id ? this._hass?.states[id] : undefined; }
  _num(id) { const s = this._st(id); return s ? parseFloat(s.state) : NaN; }
  _tid(key) { return (this._config.therme?.values || []).find((v) => v.key === key)?.entity; }

  _ids() {
    const c = this._config, ids = [];
    for (const f of c.floors) for (const r of f.rooms) {
      ids.push(r.climate, r.power, r.temp, r.humidity, r.valve, r.extra?.entity, r.extra?.power);
      for (const w of r.windows || []) ids.push(w.contact, w.tilt);
    }
    const t = c.therme; if (t) ids.push(t.power, t.mode, t.winter, ...(t.values || []).map((v) => v.entity));
    return ids.filter(Boolean);
  }

  /* ---------- Verlaufsdaten ---------- */
  async _hget(ids, hours, full, range) {
    const end = range ? new Date(range.t1 * 1000) : new Date(), start = range ? new Date(range.t0 * 1000) : new Date(end.getTime() - hours * 3600e3);
    return this._hass.callWS({
      type: "history/history_during_period",
      start_time: start.toISOString(), end_time: end.toISOString(), entity_ids: ids,
      include_start_time_state: true, significant_changes_only: false, minimal_response: !full, no_attributes: !full,
    });
  }

  // liefert gecachte Daten (oder null, solange sie laden) und stößt bei Bedarf einen Abruf an (Standard: Cache 5 min)
  _cache(key, fn, ttl = 300000) {
    const c = this._hc.get(key);
    if (c && (c.busy || Date.now() - c.t < ttl)) return c.data;
    this._hc.set(key, { t: c?.t ?? 0, data: c?.data ?? null, busy: true });
    const done = (data) => { this._hc.set(key, { t: Date.now(), data, busy: false }); this._hrev++; this._render(true); };
    fn().then((d) => done(d || {})).catch(() => done({}));
    return c?.data ?? null;
  }
  _hist(key, ids, hours, full = false, range, ttl) {
    ids = [...new Set(ids.filter(Boolean))].filter((id) => this._st(id));
    if (!ids.length) return {};
    return this._cache(key, () => this._hget(ids, hours, full, range), ttl);
  }
  _stats(key, ids, a, b, period, ttl) {
    ids = [...new Set(ids.filter(Boolean))].filter((id) => this._st(id));
    if (!ids.length) return {};
    return this._cache(key, () => this._hass.callWS({ type: "recorder/statistics_during_period", start_time: new Date(a * 1000).toISOString(), end_time: new Date(b * 1000).toISOString(), statistic_ids: ids, period, types: ["mean"] }), ttl);
  }

  /* ---------- Lernen (Nachheizdauer) ---------- */
  async _loadLearn() {
    if (this._learnTried || !this._hass) return;
    this._learnTried = true;
    try {
      const r = await this._hass.callWS({ type: "frontend/get_user_data", key: "mg_climate_learn" });
      this._mergeLearn(r?.value, false);
    } catch (e) { /* kein Nutzerspeicher: Lernen läuft nur lokal */ }
  }
  _mergeLearn(v, replace) {
    if (!isObj(v)) return 0;
    let n = 0;
    const clean = {};
    for (const k of Object.keys(v)) if (Array.isArray(v[k])) {
      const a = v[k].filter((x) => typeof x === "number" && x > 0 && x <= 480);
      if (a.length) { clean[k] = a; n += a.length; }
    }
    if (replace) this._learn = {};
    for (const k of Object.keys(clean)) this._learn[k] = replace ? clean[k].slice(-20) : [...clean[k], ...(this._learn[k] || [])].slice(-20);
    this._lrev++; this._render(true);
    return n;
  }
  _saveLearn() {
    clearTimeout(this._lT);
    this._lT = setTimeout(() => { this._hass?.callWS({ type: "frontend/set_user_data", key: "mg_climate_learn", value: this._learn }).catch(() => {}); }, 15000);
  }

  // Beim ersten Laden aus den letzten 24 h herleiten, seit wann ein Raum schon „Ventil auf + zu kalt“ ist
  _seedRuns() {
    if (this._seedTried) return;
    const rooms = this._rooms(), ids = [...new Set(rooms.flatMap((r) => [r.climate, r.valve]).filter(Boolean))].filter((id) => this._st(id));
    if (!ids.length) return;
    this._seedTried = true;
    this._hget(ids, 24, true).then((h) => {
      const t1 = Date.now() / 1000, t0 = t1 - 86400, N = 288, cfg = this._config;
      for (const r of rooms) {
        const x = this._check(r), cl = h?.[r.climate];
        if (!x?.cond || !cl?.length) continue;
        const cur = sample(numSeries(cl, "current_temperature"), t0, t1, N), tgt = sample(numSeries(cl, "temperature"), t0, t1, N);
        const st = sample(strSeries(cl), t0, t1, N), hasAct = cl.some((e) => attrOf(e, "hvac_action") != null);
        const act = hasAct ? sample(attrSeries(cl, "hvac_action"), t0, t1, N) : null;
        let vs = r.valve && h[r.valve]?.length ? numSeries(h[r.valve]) : null;
        if (!vs) for (const k of ["valve_position", "pi_heating_demand", "position", "valve"]) { const q = numSeries(cl, k); if (q.length) { vs = q; break; } }
        const valve = vs ? sample(vs, t0, t1, N) : null;
        const ok = (k) => st[k] !== "off" && cur[k] != null && tgt[k] != null && tgt[k] - cur[k] >= cfg.short_gap &&
          (valve ? valve[k] != null && valve[k] >= cfg.full_valve : act ? act[k] === "heating" : st[k] === "heat");
        let k = N; while (k >= 0 && ok(k)) k--;
        const start = k < 0 ? t0 : t0 + (t1 - t0) * (k + 1) / N;
        this._ss[r.name] = Math.min(this._ss[r.name] ?? Infinity, start * 1000);
      }
      this._lrev++; this._render(true);
    }).catch(() => {});
  }

  // Aufheiz-Episode: Raum fällt auf ≥ 1 K unter Soll → wieder bis 0,3 K an Soll. Nur beobachtete Episoden zählen.
  _track() {
    if (!this._config || !this._hass) return;
    this._seedRuns();
    const now = Date.now(), gapMin = this._config.short_gap;
    for (const f of this._config.floors) for (const r of f.rooms) {
      if (!r.climate || r.type) continue;
      const x = this._check(r), e = this._ep[r.name];
      if (x?.cond) this._ss[r.name] ??= now; else delete this._ss[r.name];
      if (!x || x.k === "paused" || x.k === "off") { delete this._ep[r.name]; delete this._pg[r.name]; continue; }
      const prev = this._pg[r.name]; this._pg[r.name] = x.gap;
      if (!e) { if (prev != null && prev < gapMin && x.gap >= gapMin) this._ep[r.name] = { t: now, tgt: x.tgt }; continue; }
      if (Math.abs(x.tgt - e.tgt) > 0.5) { delete this._ep[r.name]; continue; }
      if (x.gap <= 0.3) {
        const m = (now - e.t) / 60000; delete this._ep[r.name];
        if (m >= 5 && m <= 480) { (this._learn[r.name] ||= []).push(Math.round(m)); this._learn[r.name] = this._learn[r.name].slice(-20); this._lrev++; this._saveLearn(); }
      }
    }
  }

  /* ---------- Bausteine ---------- */
  _window(w) {
    const s = this._st(w.contact), tilt = this._num(w.tilt);
    if (!s || OFFLINE.includes(s.state)) return { k: "na", t: "?", c: "#8b91a1", i: "mdi:window-closed-variant" };
    if (!isNaN(tilt) && tilt > this._config.tilt_threshold) return { k: "tilt", t: "gekippt", c: "#eab308", i: "mdi:window-open-variant" };
    if (s.state === "on") return { k: "open", t: "offen", c: "#f87171", i: "mdi:window-open-variant" };
    return { k: "zu", t: "zu", c: "#34d399", i: "mdi:window-closed-variant" };
  }

  _winChips(list) {
    return (list || []).map((w) => {
      const x = this._window(w);
      return `<button class="chip w" style="--cc:${x.c}" data-act="more" data-entity="${esc(w.contact)}">${icon(x.i)}${w.name ? `<span class="wn">${esc(w.name)}</span>` : ""}${x.t}</button>`;
    }).join("");
  }

  _valChip(id, ic, color, unit, dec = 1) {
    if (!id || !this._st(id)) return "";
    const v = this._num(id);
    return `<button class="chip" style="--cc:${color}" data-act="more" data-entity="${esc(id)}">${icon(ic)}${isNaN(v) ? "–" : de(v, dec)}${unit}</button>`;
  }

  _kind(c) {
    if (!c || OFFLINE.includes(c.state)) return "na";
    if (c.state === "off") return "off";   // hvac_action bleibt bei vielen Thermostaten nach dem Ausschalten auf „heating“ stehen
    const a = c.attributes, act = a.hvac_action, m = act || c.state;
    // Ohne hvac_action ist c.state nur der Modus. Dann Ist/Soll vergleichen (0,3 K Hysterese).
    const cur = Number(a.current_temperature), tgt = Number(a.temperature);
    const known = !act && a.current_temperature != null && a.temperature != null && !isNaN(cur) && !isNaN(tgt);
    if (["heating", "preheating", "heat"].includes(m)) return known && cur >= tgt - 0.3 ? "idle" : "heat";
    if (["cooling", "cool"].includes(m)) return known && cur <= tgt + 0.3 ? "idle" : "cool";
    if (["drying", "dry"].includes(m)) return "dry";
    if (["fan", "fan_only"].includes(m)) return "fan";
    if (m === "off" || c.state === "off") return "off";
    return "idle";
  }

  _tile(r) {
    const chips = `<div class="chips">
        ${this._valChip(r.temp, "mdi:thermometer", "#fb923c", " °C")}
        ${this._valChip(r.humidity, "mdi:water-percent", "#60a5fa", " %", 0)}
        ${this._winChips(r.windows)}</div>`;

    if (r.type === "dehumidifier") {
      const p = this._num(r.power), on = !isNaN(p) && p > (r.threshold ?? 3);
      return `<div class="rt ${on ? "dry" : "off"}" style="--a:${on ? "#a78bfa" : "#8b91a1"}" data-act="more" data-entity="${esc(r.power)}">
        <div class="rtop"><span class="rico">${icon("mdi:air-humidifier")}</span>
          <span class="rtx"><span class="rname">${esc(r.name)}</span><span class="rsub">${on ? "Läuft" : "Aus"} · ${isNaN(p) ? "–" : de(p, 1) + " W"}</span></span></div>
        ${chips}</div>`;
    }

    const c = this._st(r.climate), kind = this._kind(c), K = KIND[kind];
    const isAC = r.ac ?? (c?.attributes?.hvac_modes || []).includes("cool");
    const ic = kind === "cool" ? "mdi:snowflake" : kind === "dry" ? "mdi:water-percent" : isAC ? "mdi:air-conditioner" : kind === "off" || kind === "na" ? "mdi:radiator-off" : "mdi:radiator";
    const cur = c?.attributes?.current_temperature;
    const wins = (r.windows || []).map((w) => this._window(w));
    const warn = wins.some((w) => w.k === "open" || w.k === "tilt") && (kind === "heat" || kind === "cool");
    let sub = K.t + (cur != null && kind !== "na" ? ` · ${de(cur, 1)} °C` : "");
    if (warn) sub = `${K.t} · Fenster ${wins.some((w) => w.k === "open") ? "offen" : "gekippt"}!`;

    const pend = this._pending[r.climate];
    const target = pend ? pend.value : c?.attributes?.temperature;
    const tgt = target != null && kind !== "na" ? `<div class="tgt">
        <button class="tb" data-act="tset" data-entity="${esc(r.climate)}" data-d="-1" aria-label="kälter">−</button>
        <span class="tv">${de(target, 1)}</span>
        <button class="tb" data-act="tset" data-entity="${esc(r.climate)}" data-d="1" aria-label="wärmer">+</button></div>` : "";

    let extra = "";
    if (r.extra) {
      const x = r.extra, p = this._num(x.power), hot = !isNaN(p) && p > (x.threshold ?? 1);
      // idle_color: Schalter an, Leistung unter der Schwelle = „an, heizt nicht“; 0 W bleibt grau
      const idle = !hot && !isNaN(p) && !!x.idle_color && p >= (x.idle_min ?? 0.1), on = hot || idle, rc = hot ? x.color_on : idle ? x.idle_color : "";
      extra = `<button class="rx ${on ? "on" : ""}" ${on && rc ? `style="--rc:${esc(rc)}"` : ""} data-act="more" data-entity="${esc(r.extra.entity)}">${icon(r.extra.icon || "mdi:power")}<span>${esc(r.extra.name)}</span>
        <b>${isNaN(p) ? "–" : (idle && p < 10 ? de(p, 1) : Math.round(p)) + " W"}</b></button>`;
    }
    return `<div class="rt ${kind} ${warn ? "warnb" : ""}" style="--a:${K.c}" data-act="more" data-entity="${esc(r.climate)}">
      <div class="rtop"><span class="rico">${icon(ic)}</span>
        <span class="rtx"><span class="rname">${esc(r.name)}</span><span class="rsub ${warn ? "warn" : ""}">${esc(sub)}</span></span>${tgt}</div>
      ${extra}${chips}</div>`;
  }

  _therme() {
    const t = this._config.therme; if (!t) return "";
    const p = this._num(t.power), on = !isNaN(p) && p > this._config.burn_threshold;
    const winter = this._st(t.winter)?.state === "on", mode = this._st(t.mode);
    const modeChip = mode ? `<button class="mode" style="--cc:${winter ? "#f87171" : "#8b91a1"}" data-act="more" data-entity="${esc(t.mode)}">${icon(winter ? "mdi:snowflake-thermometer" : "mdi:weather-sunny")}${esc(mode.state)}</button>` : "";
    const vals = (t.values || []).map((v) => {
      const s = this._st(v.entity), n = this._num(v.entity);
      const unit = v.unit ?? (s?.attributes?.unit_of_measurement || "°C");
      return `<button class="tval" style="--cc:${v.color || "var(--muted)"}" data-act="more" data-entity="${esc(v.entity)}">
        ${icon(v.icon || "mdi:thermometer")}<b>${isNaN(n) ? "–" : de(n, 1)}<small>${esc(unit === "°C" ? "°" : unit)}</small></b><span>${esc(v.name)}</span></button>`;
    }).join("");
    return `<div class="rt therme ${on ? "burn" : ""}">
      <div class="rtop" data-act="more" data-entity="${esc(t.power)}" style="cursor:pointer"><span class="rico">${icon(on ? "mdi:fire" : "mdi:gas-burner")}</span>
        <span class="rtx"><span class="rname">${esc(t.name)} · ${on ? "Brennt" : "Standby"}</span><span class="rsub">${isNaN(p) ? "–" : Math.round(p) + " W"}${winter ? " · Wintermodus" : ""}</span></span>${modeChip}</div>
      <div class="tvals">${vals}</div></div>`;
  }

  _summary(floors) {
    let heat = 0, cool = 0, open = 0, tilt = 0, tsum = 0, tn = 0; const seenW = new Set(), seenT = new Set();
    for (const f of floors) for (const r of f.rooms) {
      if (r.climate) { const k = this._kind(this._st(r.climate)); if (k === "heat") heat++; if (k === "cool") cool++; }
      for (const w of r.windows || []) { if (seenW.has(w.contact)) continue; seenW.add(w.contact); const x = this._window(w); if (x.k === "open") open++; if (x.k === "tilt") tilt++; }
      if (r.temp && r.climate && !seenT.has(r.temp)) { seenT.add(r.temp); const v = this._num(r.temp); if (!isNaN(v)) { tsum += v; tn++; } }
    }
    const chip = (c, i, t) => `<span class="sumchip" style="--c:${c}">${icon(i)}${t}</span>`;
    return [
      heat ? chip("#f87171", "mdi:radiator", `${heat} ${heat === 1 ? "heizt" : "heizen"}`) : "",
      cool ? chip("#38bdf8", "mdi:snowflake", `${cool} ${cool === 1 ? "kühlt" : "kühlen"}`) : "",
      !heat && !cool ? chip("#8b91a1", "mdi:power-off", "Alles aus") : "",
      open ? chip("#f87171", "mdi:window-open-variant", `${open} offen`) : "",
      tilt ? chip("#eab308", "mdi:window-open-variant", `${tilt} gekippt`) : "",
      !open && !tilt ? chip("#34d399", "mdi:window-closed-variant", "Fenster zu") : "",
      tn ? chip("#fb923c", "mdi:home-thermometer", `Ø ${de(tsum / tn, 1)} °C`) : "",
    ].join("");
  }

  /* ---------- Analyse: Wärme-Check ---------- */
  _valve(r, c) {
    let v = this._num(r.valve);
    if (isNaN(v)) for (const k of ["valve_position", "pi_heating_demand", "position", "valve"]) {
      const a = parseFloat(c?.attributes?.[k]);
      if (!isNaN(a)) { v = a; break; }
    }
    return v;
  }

  // Zustand eines Heizungsraums: ok / warm (heizt auf) / short (Ventil voll offen, Raum trotzdem zu kalt) / paused (Fenster)
  _check(r) {
    if (!r.climate || r.type) return null;
    const c = this._st(r.climate);
    if (!c || OFFLINE.includes(c.state)) return null;
    const a = c.attributes;
    if (r.ac ?? (a.hvac_modes || []).includes("cool")) return null;
    const cur = Number(a.current_temperature), tgt = Number(a.temperature);
    if (c.state === "off") {   // Thermostat aus (z. B. wegen Lüften): Raum bleibt in der Liste
      const wOpen = (r.windows || []).map((w) => this._window(w)).find((w) => w.k === "open" || w.k === "tilt");
      return { r, k: wOpen ? "paused" : "off", t: wOpen ? `Aus · Fenster ${wOpen.t} – pausiert` : "Aus", col: wOpen ? "#60a5fa" : "#8b91a1",
        cur: a.current_temperature == null ? NaN : cur, tgt: a.temperature == null ? NaN : tgt, gap: NaN, v: NaN, cond: false };
    }
    if (a.current_temperature == null || a.temperature == null || isNaN(cur) || isNaN(tgt)) return null;
    const cfg = this._config, v = this._valve(r, c), gap = tgt - cur;
    const win = (r.windows || []).some((w) => ["open", "tilt"].includes(this._window(w).k));
    // „Ventil auf“: gemessene Stellung, sonst meldet das Thermostat „heizt“
    const demand = !isNaN(v) ? v >= cfg.full_valve : this._kind(c) === "heat";
    const cond = !win && demand && gap >= cfg.short_gap;
    const since = this._ss[r.name], mins = since ? (Date.now() - since) / 60000 : 0;
    let k, t, col;
    if (win) { k = "paused"; t = "Fenster offen – pausiert"; col = "#60a5fa"; }
    else if (cond && mins >= cfg.short_minutes) { k = "short"; t = `Wärme kommt nicht an · seit ${fmtDur(mins)}`; col = "#f87171"; }
    else if (gap >= cfg.short_gap) { k = "warm"; t = (demand ? "Heizt auf" + (cond && mins >= 1 ? ` · seit ${fmtDur(mins)} unter Soll` : "") : "Unter Soll") + (!isNaN(v) ? ` · Ventil ${Math.round(v)} %` : ""); col = "#fb923c"; }
    else {
      k = "ok"; col = "#34d399";
      // Thermostat meldet noch „heizt“, obwohl der Raum (fast) am Soll ist: nicht als „erreicht“ ausgeben
      t = !demand ? "Soll erreicht" : gap >= 0.3 ? `Fast erreicht · heizt noch (−${de(gap, 1)} K)` : "Soll erreicht · Thermostat hält die Temperatur";
    }
    return { r, k, t, col, cur, tgt, gap, v, cond };
  }

  _diagnose(rows) {
    const demand = rows.filter((x) => x.k === "short" || x.k === "warm"), short = rows.filter((x) => x.k === "short");
    const house = demand.length >= 3 && short.length >= Math.max(3, Math.ceil(0.6 * demand.length));
    if (house) return { kind: "house", cls: "bad", t: `<b>Anlage:</b> Bei ${short.length} von ${demand.length} Räumen mit Wärmebedarf sind die Ventile voll offen und es wird trotzdem nicht warm. Das spricht eher für die Anlage (Vorlauftemperatur/Heizkurve, Pumpe, Hydraulik) als für einzelne Heizkörper.` };
    if (short.length) return { kind: "single", cls: "warnn", t: `<b>Einzelne Räume:</b> ${short.map((x) => esc(x.r.name)).join(", ")} – Ventil voll offen, Raum aber ≥ ${de(this._config.short_gap, 0)} K zu kalt. Heizkörper entlüften, Ventil/Thermostat prüfen oder Heizkörper zu klein.` };
    if (!demand.length) return { kind: "none", cls: "good", t: "Aktuell fordert kein Raum zusätzliche Wärme an." };
    return { kind: "none", cls: "good", t: `<b>Alles in Ordnung:</b> ${demand.length} ${demand.length === 1 ? "Raum heizt" : "Räume heizen"} auf, überall öffnet das Ventil noch weiter oder die Wärme kommt an.` };
  }

  _alert() {
    const rows = this._rooms().map((r) => this._check(r)).filter(Boolean);
    return rows.some((x) => x.k === "short");
  }

  _rooms() { const out = []; for (const f of this._config.floors) for (const r of f.rooms) if (r.climate && !r.type) out.push(r); return out; }

  /* ---------- Analyse: Diagramme ---------- */
  _svg(o) {
    const W = Math.max(360, Math.min(1100, (this.clientWidth || 700) - 90)), H = o.h || 190, L = 40, R = 10, T = 8, B = 20, pw = W - L - R, ph = H - T - B;
    let lo = o.min, hi = o.max, any = false, dl = Infinity, dh = -Infinity;
    for (const l of o.lines) for (const p of l.pts) if (p) { any = true; dl = Math.min(dl, p[1]); dh = Math.max(dh, p[1]); }
    if (!any) return `<div class="empty">Keine Verlaufsdaten</div>`;
    let step;
    if (lo == null && hi == null) {
      // „schöne“ Achse: Schritte 1 / 2 / 5 / 10 × 10^n, Grenzen auf volle Schritte
      const cand = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
      step = cand.find((st) => Math.ceil(dh / st - 1e-9) - Math.floor(dl / st + 1e-9) <= 5) || 1000;
      lo = Math.floor(dl / step + 1e-9) * step; hi = Math.ceil(dh / step - 1e-9) * step;
      if (hi - lo < step) hi = lo + step;
    } else {
      if (lo == null || hi == null) { const pad = Math.max(0.5, (dh - dl) * 0.12); if (lo == null) lo = dl - pad; if (hi == null) hi = dh + pad; }
      if (hi - lo < 1e-6) hi = lo + 1;
      step = (hi - lo) / 4;
    }
    const x = (t) => L + (t - o.t0) / (o.t1 - o.t0) * pw, y = (v) => T + (1 - (v - lo) / (hi - lo)) * ph;
    const runs = (pts) => { const out = []; let cur = []; for (const p of pts) { if (!p) { if (cur.length) out.push(cur); cur = []; } else cur.push(p); } if (cur.length) out.push(cur); return out; };
    const path = (pts) => runs(pts).map((r) => r.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join("")).join("");
    const area = (pts) => runs(pts).map((r) => `M${x(r[0][0]).toFixed(1)} ${y(lo).toFixed(1)}` + r.map((p) => `L${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join("") + `L${x(r[r.length - 1][0]).toFixed(1)} ${y(lo).toFixed(1)}Z`).join("");
    let g = "";
    const cnt = Math.max(1, Math.round((hi - lo) / step));
    for (let i = 0; i <= cnt; i++) {
      const v = lo + step * i, yy = y(v).toFixed(1);
      g += `<line class="gl" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/><text class="ax" x="${L - 6}" y="${(+yy + 3).toFixed(1)}" text-anchor="end">${de(v, o.dec ?? (step >= 1 - 1e-9 ? 0 : 1))}</text>`;
    }
    const ticks = o.ticks || [0, 1, 2, 3, 4].map((i) => { const t = o.t0 + (o.t1 - o.t0) * i / 4; return [t, hhmm(t)]; });
    for (const [t, lab] of ticks) {
      const xx = x(t); if (xx < L - 1 || xx > W - R + 1) continue;
      const an = xx < L + 18 ? "start" : xx > W - R - 18 ? "end" : "middle";
      if (o.ticks) g += `<line class="gl" x1="${xx.toFixed(1)}" x2="${xx.toFixed(1)}" y1="${T}" y2="${T + ph}"/>`;
      g += `<text class="ax" x="${xx.toFixed(1)}" y="${H - 5}" text-anchor="${an}">${esc(lab)}</text>`;
    }
    const shade = (o.shade || []).map(([a, b, c]) => `<rect x="${x(a).toFixed(1)}" y="${T}" width="${Math.max(1, x(b) - x(a)).toFixed(1)}" height="${ph}" fill="${c}" opacity=".16"/>`).join("");
    const ls = o.lines.map((l) => (l.fill ? `<path d="${area(l.pts)}" fill="${l.color}" opacity=".18"/>` : "") +
      `<path d="${path(l.pts)}" fill="none" stroke="${l.color}" stroke-width="${l.w || 2}" ${l.dash ? `stroke-dasharray="${l.dash}"` : ""} stroke-linejoin="round" stroke-linecap="round"/>`).join("");
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">${g}${shade}${ls}</svg>`;
  }

  _legend(items) { return `<div class="legend">${items.map((i) => `<span style="--cc:${i.c}"><i></i>${esc(i.t)}</span>`).join("")}</div>`; }
  _stat(ic, color, val, label) { return `<div class="tval" style="--cc:${color}">${icon(ic)}<b>${val}</b><span>${esc(label)}</span></div>`; }
  _sec(title, ic, inner) { return `<section class="floor"><div class="fl">${icon(ic)}<span>${esc(title)}</span></div><div class="rgrid">${inner}</div></section>`; }

  // Brennerläufe aus der Leistungskurve (Lücken < 60 s werden zusammengefasst)
  _burnRuns(list, thr, t0, t1) {
    const s = numSeries(list); if (!s.length) return null;
    const iv = [];
    for (let i = 0; i < s.length; i++) if (s[i][1] > thr) {
      const a = Math.max(s[i][0], t0), b = Math.min(i + 1 < s.length ? s[i + 1][0] : t1, t1);
      if (b > a) iv.push([a, b]);
    }
    const m = [];
    for (const x of iv) { const l = m[m.length - 1]; if (l && x[0] - l[1] < 60) l[1] = Math.max(l[1], x[1]); else m.push([...x]); }
    return m;
  }

  /* ---------- Analyse: Arbeitet die Therme vernünftig? ---------- */
  // Prüft Takten, Brennwertnutzung (Rücklauf), Spreizung, Vorlauf gegen Einstellung und gegen die Heizkurve (Faustformel, nur Richtwert).
  _thermeVerdict(m) {
    const t = this._config.therme, below = t.condense_below ?? 55, room = t.room_ref ?? 20, rows = [];
    const add = (st, title, d) => rows.push({ st, title, d });
    if (!m.n) {
      const what = m.hasDhw ? "Heizbetrieb" : "Betrieb";
      if (!isNaN(m.outDay) && m.outDay < 8 && m.winter) add("warn", `Kein ${what}`, `Der Brenner hat in 24 h nicht geheizt, obwohl es Ø ${de(m.outDay, 1)} °C kalt war und der Wintermodus an ist.`);
      else add("ok", `Kein ${what}`, `In den letzten 24 h gab es keinen ${what}${m.hasDhw && m.dhwN ? " (nur Warmwasser)" : ""}.`);
    } else {
      const tk = m.n >= 10 && m.avg < 5 ? "bad" : m.n >= 6 && m.avg < 10 ? "warn" : "ok";
      add(tk, "Takten", `${m.n} Starts in 24 h, Ø ${fmtDur(m.avg)} Laufzeit${tk === "ok" ? "" : " – der Brenner schaltet zu oft. Heizkurve senken oder Mindest-Vorlauf/Hysterese prüfen."}`);
      if (!isNaN(m.retHigh)) {
        const st = m.retHigh > 0.6 ? "bad" : m.retHigh > 0.25 ? "warn" : "ok";
        add(st, "Brennwertnutzung", `Rücklauf lag in ${de(m.retHigh * 100, 0)} % der Brennerzeit über ${de(below, 0)} °C${st === "ok" ? " – meist im Brennwertbereich." : ", dann kondensiert die Therme kaum. Vorlauf/Heizkurve senken, hydraulischen Abgleich prüfen."}`);
      }
      if (!isNaN(m.spread)) {
        const lowT = !isNaN(m.fAvg) && m.fAvg < 40;   // bei niedriger Vorlauftemperatur (Teillast, Flächenheizung) ist eine kleine Spreizung normal
        const st = (m.spread < 8 && !lowT) || m.spread > 25 ? "warn" : "ok";
        add(st, "Spreizung", `Ø ${de(m.spread, 1)} K zwischen Vorlauf und Rücklauf${m.spread < 8 ? (lowT ? ` – klein, aber bei Ø ${de(m.fAvg, 0)} °C Vorlauf (Teillast/Flächenheizung) normal.` : " – sehr klein: zu viel Umlauf oder zu hoher Rücklauf.") : m.spread > 25 ? " – sehr groß: zu wenig Umlauf (Pumpe/Ventile)." : " – im üblichen Bereich (8–25 K)."}`);
      }
      if (!isNaN(m.soll) && isFinite(m.fMax)) {
        const over = m.fMax - m.soll, st = over > 12 ? "bad" : over > 5 ? "warn" : "ok";
        add(st, "Vorlauf-Einstellung", `Höchster Vorlauf ${de(m.fMax, 1)} °C bei Einstellung ${de(m.soll, 1)} °C${st === "ok" ? "." : " – die Therme überschwingt deutlich."}`);
      }
      if (!isNaN(m.curve) && !isNaN(m.outBurn) && !isNaN(m.fAvg)) {
        let exp = room + m.curve * (room - m.outBurn);
        if (!isNaN(m.soll) && m.soll > 0) exp = Math.min(exp, m.soll);
        const d = m.fAvg - exp, st = d > 8 ? "warn" : d < -10 ? "warn" : "ok";
        add(st, "Heizkurve", `Ø Vorlauf ${de(m.fAvg, 1)} °C, Richtwert der Kurve ${de(m.curve, 2)} bei Ø ${de(m.outBurn, 1)} °C Außen: ca. ${de(exp, 0)} °C${d > 8 ? " – der Vorlauf liegt deutlich darüber: Kurve zu steil oder Warmwasser-Läufe." : d < -10 ? " – der Vorlauf liegt deutlich darunter: Teillast oder die Therme begrenzt." : "."}`);
      }
    }
    if (m.hasDhw) add("ok", "Warmwasser", `${m.dhwN} ${m.dhwN === 1 ? "Ladung" : "Ladungen"}, zusammen ${fmtDur(m.dhwMin || 0)}${isNaN(m.wNow) ? "" : `, Brauchwasser aktuell ${de(m.wNow, 1)} °C`}. Diese Zeiten sind aus den Prüfungen oben herausgerechnet.`);
    const worst = rows.some((r) => r.st === "bad") ? "bad" : rows.some((r) => r.st === "warn") ? "warn" : "ok";
    const C = { ok: "#34d399", warn: "#fb923c", bad: "#f87171" }, T = { ok: "arbeitet unauffällig", warn: "hat Auffälligkeiten", bad: "arbeitet nicht sinnvoll" };
    return `<div class="crow verdict" style="--cc:${C[worst]}"><span class="dot"></span><span class="cn">Therme-Check</span><span class="cs">Die Therme ${T[worst]}</span></div>` +
      `<div class="cwrap">${rows.map((r) => `<div class="crow" style="--cc:${C[r.st]}"><span class="dot"></span><span class="cn">${esc(r.title)}</span><span class="cs" style="color:var(--text);font-weight:500">${esc(r.d)}</span></div>`).join("")}</div>` +
      `<div class="note">Richtwerte aus den letzten 24 h.${m.hasDhw ? "" : " Läufe für Warmwasser sind darin enthalten."} Die Kurven-Prüfung nutzt die Faustformel Vorlauf = ${de(room, 0)} °C + Kurve × (${de(room, 0)} °C − Außen).</div>`;
  }

  /* ---------- Analyse: Zentralheizung (nur Anzeige) ---------- */
  _heatingSec() {
    const t = this._config.therme; if (!t) return "";
    const ids = { p: t.power, f: this._tid("flow"), r: this._tid("ret"), o: this._tid("outdoor"), w: this._tid("dhw") };
    const h = this._hist("heat", Object.values(ids), 24, false);
    const t1 = Date.now() / 1000, t0 = t1 - 86400;
    const p = this._num(t.power), on = !isNaN(p) && p > this._config.burn_threshold;
    let body;
    if (!h) body = `<div class="empty">Lade Verlauf …</div>`;
    else {
      const allRuns = this._burnRuns(h[ids.p], this._config.burn_threshold, t0, t1);
      // Heizen und Warmwasser trennen: pro 5-Minuten-Abschnitt. Warmwasser = Brenner an und die Brauchwassertemperatur steigt gerade.
      const wS = ids.w ? numSeries(h[ids.w]) : [], hasDhw = wS.length > 0;
      const M = 288, STEP = (t1 - t0) / M, fs = sample(numSeries(h[ids.f]), t0, t1, M), rs = sample(numSeries(h[ids.r]), t0, t1, M), os = sample(numSeries(h[ids.o]), t0, t1, M);
      const ws = hasDhw ? sample(wS, t0, t1, M) : [], rise = t.dhw_rise_step ?? 0.3;
      const cls = [], inRun = (tt, runs2) => runs2.some((x) => tt >= x[0] && tt < x[1]);
      for (let k = 0; k < M; k++) {
        const mid = t0 + STEP * (k + 0.5);
        if (!allRuns || !inRun(mid, allRuns)) { cls.push(null); continue; }
        const up = (i, j) => ws[i] != null && ws[j] != null && ws[j] - ws[i] >= rise;
        cls.push(hasDhw && (up(k, k + 1) || (k > 0 && up(k - 1, k))) ? "dhw" : "heat");
      }
      const spans = (c) => { const o = []; for (let k = 0; k < M; k++) if (cls[k] === c) { const a2 = t0 + STEP * k, b2 = a2 + STEP, l = o[o.length - 1]; if (l && Math.abs(a2 - l[1]) < 1) l[1] = b2; else o.push([a2, b2]); } return o; };
      const heatSpans = spans("heat"), dhwSpans = spans("dhw");
      // Läufe nach Mehrheit zuordnen (für „Starts“)
      const heatRuns = [], dhwRuns = [];
      for (const x of allRuns || []) {
        let tot = 0, d = 0;
        for (let k = 0; k < M; k++) { const mid = t0 + STEP * (k + 0.5); if (mid >= x[0] && mid < x[1] && cls[k]) { tot++; if (cls[k] === "dhw") d++; } }
        (tot ? d * 2 > tot : false) ? dhwRuns.push(x) : heatRuns.push(x);
      }
      const runs = allRuns ? heatRuns : null;
      const N = 144, flow = sample(numSeries(h[ids.f]), t0, t1, N), ret = sample(numSeries(h[ids.r]), t0, t1, N), out = sample(numSeries(h[ids.o]), t0, t1, N);
      const lines = [
        ids.f && { pts: toPts(flow, t0, t1), color: "#f87171", w: 2 },
        ids.r && { pts: toPts(ret, t0, t1), color: "#fdba74", w: 2 },
        ids.o && { pts: toPts(out, t0, t1), color: "#f7b733", w: 1.5, dash: "4 3" },
        hasDhw && { pts: toPts(sample(wS, t0, t1, N), t0, t1), color: "#93c5fd", w: 1.5 },
      ].filter(Boolean);
      const mean24 = (a) => { const v = a.filter((x) => x != null); return v.length ? v.reduce((p, q) => p + q, 0) / v.length : NaN; };
      let stats = "", notes = "";
      if (allRuns) {
        const n = heatRuns.length, mins = heatSpans.reduce((q, x) => q + (x[1] - x[0]), 0) / 60, avg = n ? mins / n : 0;
        let fSum = 0, dSum = 0, fN = 0, dN = 0, hi = 0, rN = 0, oSum = 0, oN = 0, fMax = -Infinity;
        for (let k = 0; k < M; k++) {
          if (cls[k] !== "heat") continue;   // nur Heizbetrieb
          if (fs[k] != null) { fSum += fs[k]; fN++; fMax = Math.max(fMax, fs[k]); if (rs[k] != null) { dSum += fs[k] - rs[k]; dN++; } }
          if (rs[k] != null) { rN++; if (rs[k] > (t.condense_below ?? 55)) hi++; }
          if (os[k] != null) { oSum += os[k]; oN++; }
        }
        const spread = dN ? dSum / dN : NaN;
        const dMin = dhwSpans.reduce((q, x) => q + (x[1] - x[0]), 0) / 60, wNow = this._num(ids.w);
        stats = this._stat("mdi:fire", "#f87171", fmtDur(mins), hasDhw ? "Heizbetrieb 24 h" : "Brenner 24 h") + this._stat("mdi:restart", "#fb923c", String(n), "Starts") +
          this._stat("mdi:timer-outline", "#60a5fa", n ? fmtDur(avg) : "–", "Ø Laufzeit") +
          this._stat("mdi:thermometer-chevron-up", "#f87171", fN ? `${de(fSum / fN, 1)}<small>°</small>` : "–", "Ø Vorlauf (Heizen)") +
          this._stat("mdi:swap-vertical", "#34d399", dN ? `${de(spread, 1)}<small>K</small>` : "–", "Spreizung (Heizen)") +
          (hasDhw ? this._stat("mdi:water-boiler", "#60a5fa", `${fmtDur(dMin)}`, `Warmwasser (${dhwSpans.length} ${dhwSpans.length === 1 ? "Ladung" : "Ladungen"})`) + this._stat("mdi:water-thermometer", "#60a5fa", isNaN(wNow) ? "–" : `${de(wNow, 1)}<small>°</small>`, "Brauchwasser jetzt") : "");
        notes += this._thermeVerdict({ n, avg, fAvg: fN ? fSum / fN : NaN, fMax, spread, retHigh: rN ? hi / rN : NaN, rN, outBurn: oN ? oSum / oN : NaN,
          outDay: mean24(os), soll: this._num(this._tid("soll")), curve: this._num(this._tid("curve")), winter: this._st(t.winter)?.state === "on", hasDhw, dhwN: dhwSpans.length, dhwMin: dMin, wNow });
      }
      // live: Brenner läuft, aber alle bekannten Ventile sind (fast) zu
      const valves = this._rooms().map((r) => this._valve(r, this._st(r.climate))).filter((v) => !isNaN(v));
      if (on && valves.length >= 2 && valves.every((v) => v < 20)) notes += `<div class="note bad"><b>Jetzt:</b> Der Brenner läuft, obwohl alle ${valves.length} bekannten Ventile (fast) zu sind.</div>`;
      body = (stats ? `<div class="tvals">${stats}</div>` : "") + notes +
        `<div class="chist">${this._svg({ t0, t1, lines, shade: [...heatSpans.map((x) => [x[0], x[1], "#f87171"]), ...dhwSpans.map((x) => [x[0], x[1], "#60a5fa"])], unit: "°C" })}</div>` +
        this._legend([{ c: "#f87171", t: "Vorlauf" }, { c: "#fdba74", t: "Rücklauf" }, { c: "#f7b733", t: "Außen" }, ...(hasDhw ? [{ c: "#93c5fd", t: "Brauchwasser" }] : []), { c: "#f87171", t: hasDhw ? "Heizbetrieb (Hintergrund)" : "Brenner läuft (Hintergrund)" }, ...(hasDhw ? [{ c: "#60a5fa", t: "Warmwasser (Hintergrund)" }] : [])]);
    }
    return this._sec("Zentralheizung", "mdi:gas-burner", `<div class="rt ana ${on ? "burn" : ""}">
      <div class="rtop"><span class="rico">${icon(on ? "mdi:fire" : "mdi:gas-burner")}</span>
        <span class="rtx"><span class="rname">${esc(t.name)} · ${on ? "Brennt" : "Standby"}</span><span class="rsub">Brennwerttherme · nur Anzeige · letzte 24 h${isNaN(p) ? "" : " · " + Math.round(p) + " W"}</span></span></div>${body}</div>`);
  }

  /* ---------- Analyse: Räume – kommt die Wärme an? + Geräteverlauf ---------- */
  _roomHist(x) {
    const r = x.r, c = this._st(r.climate);
    const ids = [r.climate, r.temp, r.valve];
    const h = this._hist("room:" + r.name, ids, 24, true);
    if (!h) return `<div class="empty">Lade Verlauf …</div>`;
    const t1 = Date.now() / 1000, t0 = t1 - 86400, N = 288;
    const cl = h[r.climate], tempList = r.temp && h[r.temp]?.length ? numSeries(h[r.temp]) : numSeries(cl, "current_temperature");
    const temp = sample(tempList, t0, t1, N), tgt = sample(numSeries(cl, "temperature"), t0, t1, N), st = sample(strSeries(cl), t0, t1, N);
    let vs = r.valve && h[r.valve]?.length ? numSeries(h[r.valve]) : null;
    if (!vs) for (const k of ["valve_position", "pi_heating_demand", "position", "valve"]) { const s = numSeries(cl, k); if (s.length) { vs = s; break; } }
    const valve = vs ? sample(vs, t0, t1, N) : null;
    const hasAct = (cl || []).some((e) => attrOf(e, "hvac_action") != null), act = hasAct ? sample(attrSeries(cl, "hvac_action"), t0, t1, N) : null;
    const step = 24 / N; let heated = 0, full = 0, fs = 0;
    for (let k = 0; k <= N; k++) {
      if (tgt[k] == null || temp[k] == null || ["off", "unavailable", "unknown", null].includes(st[k])) continue;
      heated += step;
      const v = valve?.[k];
      const dem = valve ? v != null && v >= this._config.full_valve : act ? act[k] === "heating" : st[k] === "heat";
      if (dem) { full += step; if (tgt[k] - temp[k] >= this._config.short_gap) fs += step; }
    }
    const lines = [{ pts: toPts(temp, t0, t1), color: "#fb923c", w: 2 }, { pts: toPts(tgt, t0, t1), color: "#38bdf8", w: 1.5, dash: "4 3" }];
    let out = `<div class="chist">${this._svg({ t0, t1, lines, h: 170 })}</div>` + this._legend([{ c: "#fb923c", t: "Raumtemperatur" }, { c: "#38bdf8", t: "Soll" }]);
    if (valve) out += `<div class="chist">${this._svg({ t0, t1, lines: [{ pts: toPts(valve, t0, t1), color: "#a78bfa", w: 1.5, fill: true }], min: 0, max: 100, h: 110, dec: 0 })}</div>` + this._legend([{ c: "#a78bfa", t: "Ventilöffnung %" }]);
    out += `<div class="note">${valve
      ? `Letzte 24 h: Ventil ≥ ${this._config.full_valve} % für <b>${de(full, 1)} h</b>, davon <b>${de(fs, 1)} h</b> mindestens ${de(this._config.short_gap, 0)} K unter Soll${heated > 0 ? ` (${de(fs / heated * 100, 0)} % der Heizzeit)` : ""}.`
      : `Letzte 24 h: Thermostat heizte <b>${de(full, 1)} h</b>, davon <b>${de(fs, 1)} h</b> mindestens ${de(this._config.short_gap, 0)} K unter Soll${heated > 0 ? ` (${de(fs / heated * 100, 0)} % der Heizzeit)` : ""}. Ohne Ventilwert gilt „heizt“ als Ventil auf.`}</div>`;
    return out;
  }

  _checkSec() {
    const rows = this._rooms().map((r) => this._check(r)).filter(Boolean);
    const d = this._diagnose(rows);
    const list = rows.map((x) => {
      const open = this._open.has(x.r.name);
      const meta = `Ist ${isNaN(x.cur) ? "–" : de(x.cur, 1)} · Soll ${isNaN(x.tgt) ? "–" : de(x.tgt, 1)}${isNaN(x.v) ? "" : ` · Ventil ${Math.round(x.v)} %`}`;
      return `<button class="crow" style="--cc:${x.col}" data-act="rowtoggle" data-room="${esc(x.r.name)}"><span class="dot"></span><span class="cn">${esc(x.r.name)}</span><span class="cs">${esc(x.t)}</span><span class="cm">${meta}</span>${icon(open ? "mdi:chevron-up" : "mdi:chevron-down")}</button>` +
        (open ? `<div class="cwrap">${this._roomHist(x)}</div>` : "");
    }).join("");
    const info = `<div class="note ${d.cls}">${d.t}</div>` +
      "";
    return this._sec("Räume: kommt die Wärme an?", "mdi:radiator", `<div class="rt ana"><div class="note">Als „kommt nicht an“ gilt: Ventil auf (≥ ${this._config.full_valve} %, ohne Ventilwert: Thermostat meldet „heizt“) und Raum ≥ ${de(this._config.short_gap, 0)} K unter Soll – seit mindestens ${fmtDur(this._config.short_minutes)}. Zeile antippen für den 24-h-Verlauf des Geräts.</div>${info}<div class="cwrap">${list || '<div class="empty">Keine Heizungsräume mit Soll- und Ist-Temperatur.</div>'}</div></div>`);
  }

  /* ---------- Analyse: Heizzeiten (wann und wie lange sind die Ventile offen?) ---------- */
  _valveSec() {
    const rooms = this._rooms().filter((r) => { const c = this._st(r.climate); return c && !(r.ac ?? (c.attributes.hvac_modes || []).includes("cool")); });
    const hp = this._vp, R = this._hRange(hp), tn = Date.now() / 1000, lim = Math.min(tn, R.b), cfg = this._config;
    const ctrl = this._hCtrl(R, hp, "vp", [["24h", "24 h"], ["day", "Tag"]]);
    const wrapC = (inner) => this._sec("Heizzeiten der Heizkörper", "mdi:radiator", `<div class="rt ana">${ctrl}${inner}</div>`);
    if (!rooms.length) return wrapC('<div class="empty">Keine Heizungsräume.</div>');
    const ids = rooms.flatMap((r) => [r.climate, r.valve, ...(r.windows || []).flatMap((w) => [w.contact, w.tilt])]).filter(Boolean);
    const h = this._hist(`valve:${hp.mode}:${R.a}`, ids, 0, true, { t0: R.a, t1: lim }, R.b < tn ? 3600e3 : 300e3);
    if (!h) return wrapC('<div class="empty">Lade Verlauf …</div>');
    const VC = { heat: "#fb923c", ok: "#34d399", win: "#60a5fa", wait: "#eab308", off: "#6b7280" };
    const STEP = 300, N = Math.max(1, Math.ceil((lim - R.a) / STEP)), rows = [];
    for (const r of rooms) {
      const cl = h[r.climate]; if (!cl?.length) continue;
      const st = sample(strSeries(cl), R.a, R.a + N * STEP, N);
      const hasAct = cl.some((e) => attrOf(e, "hvac_action") != null), act = hasAct ? sample(attrSeries(cl, "hvac_action"), R.a, R.a + N * STEP, N) : null;
      let vs = r.valve && h[r.valve]?.length ? numSeries(h[r.valve]) : null;
      if (!vs) for (const k of ["valve_position", "pi_heating_demand", "position", "valve"]) { const q = numSeries(cl, k); if (q.length) { vs = q; break; } }
      const valve = vs ? sample(vs, R.a, R.a + N * STEP, N) : null;
      const cur = sample(numSeries(cl, "current_temperature"), R.a, R.a + N * STEP, N), tgt = sample(numSeries(cl, "temperature"), R.a, R.a + N * STEP, N);
      const open = (k) => st[k] !== "off" && (valve ? valve[k] != null && valve[k] >= (cfg.open_valve ?? 5)
        : act ? act[k] === "heating" : st[k] === "heat" && cur[k] != null && tgt[k] != null && tgt[k] - cur[k] >= 0.3);
      const segs = [];
      for (let k = 0; k < N; k++) {
        if (!open(k)) continue;
        const a = R.a + k * STEP, b = Math.min(a + STEP, lim), l = segs[segs.length - 1];
        if (l && a - l[1] <= STEP) l[1] = b; else segs.push([a, b]);
      }
      // Warum heizt es (nicht)? heizt / Fenster auf / aus / Soll erreicht / unter Soll ohne Heizen
      const wins = (r.windows || []).map((w) => ({ c: h[w.contact]?.length ? sample(strSeries(h[w.contact]), R.a, R.a + N * STEP, N) : null, t: w.tilt && h[w.tilt]?.length ? sample(numSeries(h[w.tilt]), R.a, R.a + N * STEP, N) : null }));
      const winOpen = (k) => wins.some((w) => w.c?.[k] === "on" || (w.t?.[k] != null && w.t[k] > cfg.tilt_threshold));
      const catAt = (k) => {
        if (st[k] == null) return null;
        if (open(k)) return "heat";
        if (winOpen(k)) return "win";
        if (st[k] === "off") return "off";
        return cur[k] != null && tgt[k] != null && tgt[k] - cur[k] > 0.5 ? "wait" : "ok";
      };
      const cruns = [], strip = []; let winMin = 0;
      for (let k = 0; k < N; k++) {
        const a = R.a + k * STEP, b = Math.min(a + STEP, lim), c = catAt(k);
        if (c) { const l = cruns[cruns.length - 1]; if (l && l.c === c && a - l.b <= STEP) l.b = b; else cruns.push({ c, a, b }); }
        if (st[k] != null && winOpen(k)) { winMin += (b - a) / 60; if (open(k)) { const l = strip[strip.length - 1]; if (l && a - l[1] <= STEP) l[1] = b; else strip.push([a, b]); } }
      }
      const inSpan = (c) => (segs.length ? cruns.filter((q) => q.c === c).reduce((q, x) => q + Math.max(0, Math.min(x.b, segs[segs.length - 1][1]) - Math.max(x.a, segs[0][0])) / 60, 0) : 0);
      rows.push({ r, segs, cruns, strip, winMin, idle: inSpan("ok"), wait: inSpan("wait"), mins: segs.reduce((q, x) => q + (x[1] - x[0]), 0) / 60, exact: !!valve || hasAct });
    }
    if (!rows.length) return wrapC('<div class="empty">Keine Verlaufsdaten</div>');
    const hend = (t) => (hp.mode === "day" && t >= R.b - 1 ? "24:00" : hhmm(t)), all = rows.flatMap((x) => x.segs), first = all.length ? Math.min(...all.map((x) => x[0])) : null, last = all.length ? Math.max(...all.map((x) => x[1])) : null;
    const longest = Math.max(0, ...all.map((x) => (x[1] - x[0]) / 60)), avgMin = rows.reduce((q, x) => q + x.mins, 0) / rows.length;
    const avgIdle = rows.reduce((q, x) => q + x.idle, 0) / rows.length;
    const tiles = this._stat("mdi:clock-start", "#fb923c", first ? hhmm(first) : "–", "Erstes Öffnen") + this._stat("mdi:clock-end", "#fb923c", last ? hend(last) : "–", "Letztes Schließen") +
      this._stat("mdi:arrow-expand-horizontal", "#8b91a1", first ? fmtDur((last - first) / 60) : "–", "Zeitspanne erste–letzte") + this._stat("mdi:radiator", "#fb923c", fmtDur(avgMin), "Ø geheizt je Raum") +
      this._stat("mdi:pause-circle-outline", "#34d399", fmtDur(avgIdle), "Ø Leerlauf je Raum") + this._stat("mdi:timeline-clock", "#60a5fa", longest ? fmtDur(longest) : "–", "Längste Phase");
    // Zeitstrahl: pro Raum eine Zeile, Balken = Ventil offen
    const W = Math.max(360, Math.min(1100, (this.clientWidth || 700) - 90)), LBL = W < 520 ? 84 : 120, RW = 24, GAP = 8, T = 6, B = 22, H = T + rows.length * (RW + GAP) + B, pw = W - LBL - 10;
    const x = (t) => LBL + (t - R.a) / (R.b - R.a) * pw;
    let g = "";
    for (const [t, lab] of this._hTicks(R, hp.mode)) { const xx = x(t); if (xx < LBL - 1 || xx > W - 9) continue; g += `<line class="gl" x1="${xx.toFixed(1)}" x2="${xx.toFixed(1)}" y1="${T}" y2="${H - B}"/><text class="ax" x="${xx.toFixed(1)}" y="${H - 6}" text-anchor="${xx < LBL + 18 ? "start" : xx > W - 28 ? "end" : "middle"}">${esc(lab)}</text>`; }
    rows.forEach((row, i) => {
      const y0 = T + i * (RW + GAP);
      g += `<text class="rl" x="${LBL - 8}" y="${y0 + RW / 2 + 4}" text-anchor="end">${esc(row.r.name.length > 14 ? row.r.name.slice(0, 13) + "…" : row.r.name)}</text><rect x="${LBL}" y="${y0}" width="${pw}" height="${RW}" rx="6" fill="rgba(255,255,255,.035)"/>`;
      for (const q of row.cruns) g += `<rect x="${x(q.a).toFixed(1)}" y="${y0 + 2}" width="${Math.max(2, x(q.b) - x(q.a)).toFixed(1)}" height="${RW - 4}" rx="4" fill="${VC[q.c]}" opacity="${q.c === "ok" ? ".55" : ".9"}"/>`;
      for (const [a, b] of row.strip) g += `<rect x="${x(a).toFixed(1)}" y="${y0 + RW - 7}" width="${Math.max(2, x(b) - x(a)).toFixed(1)}" height="5" rx="2" fill="${VC.win}"/>`;
    });
    if (tn < R.b && tn > R.a) g += `<line x1="${x(tn).toFixed(1)}" x2="${x(tn).toFixed(1)}" y1="${T}" y2="${H - B}" stroke="#38bdf8" stroke-width="1.5" stroke-dasharray="3 3"/>`;
    const list = rows.map((row) => {
      const n = row.segs.length, f = row.segs[0], l = row.segs[n - 1];
      return `<div class="crow" style="--cc:${row.mins ? "#fb923c" : "#8b91a1"}"><span class="dot"></span><span class="cn">${esc(row.r.name)}</span><span class="cs">${row.mins ? `<span style="color:${VC.heat}">${fmtDur(row.mins)} offen</span>` : `<span style="color:${VC.off}">nicht geöffnet</span>`}${row.mins && row.idle >= 1 ? ` · <span style="color:${VC.ok}">${fmtDur(row.idle)} Leerlauf</span>` : ""}${row.mins && row.wait >= 1 ? ` · <span style="color:${VC.wait}">${fmtDur(row.wait)} unter Soll, Ventil zu</span>` : ""}</span><span class="cm">${n ? `${n} ${n === 1 ? "Phase" : "Phasen"} · ${hhmm(f[0])} – ${hend(l[1])}` : "–"}${row.winMin >= 1 ? ` · <span style="color:${VC.win}">Fenster auf ${fmtDur(row.winMin)}</span>` : ""}${row.exact ? "" : " · geschätzt"}</span></div>`;
    }).join("");
    return wrapC(`<div class="tvals">${tiles}</div><div class="chist"><svg class="chart" viewBox="0 0 ${W} ${H}" role="img">${g}</svg></div>` +
      this._legend([{ c: VC.heat, t: "Heizt (Ventil offen)" }, { c: VC.ok, t: "Soll erreicht" }, { c: VC.win, t: "Fenster auf" }, { c: VC.wait, t: "Unter Soll, Ventil zu" }, { c: VC.off, t: "Thermostat aus" }]) +
      `<div class="note">„Heizt“ heißt: Ventilstellung ≥ ${de(cfg.open_valve ?? 5, 0)} %, ohne Ventilwert meldet das Thermostat „heizt“. Ein blauer Streifen unten am orangen Balken bedeutet: Es wurde geheizt, während ein Fenster offen war. Die gestrichelte Linie ist die aktuelle Uhrzeit.</div><div class="cwrap">${list}</div>`);
  }

  /* ---------- Analyse: Haus-Temperaturverlauf (volle Stunden, Zeitraum wählbar) ---------- */
  _outdoor() {
    const c = this._config;
    return c.outdoor || this._tid("outdoor") || (c.therme?.values || []).find((v) => /gart|auß|auss|outdoor/i.test(v.name || ""))?.entity;
  }

  _hRange(hp = this._hp) {
    const { mode, off } = hp, now = new Date(), tn = now.getTime() / 1000, T = (d) => d.getTime() / 1000;
    const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
    if (mode === "24h") { const f = new Date(now); f.setMinutes(0, 0, 0); return { a: T(f) - 86400, b: tn, bin: 3600, hist: true }; }
    if (mode === "day") return { a: T(new Date(y, m, d + off)), b: T(new Date(y, m, d + off + 1)), bin: 3600, hist: true };
    if (mode === "week") { const wd = (now.getDay() + 6) % 7, s0 = d - wd + off * 7; return { a: T(new Date(y, m, s0)), b: T(new Date(y, m, s0 + 7)), bin: 3600, per: "hour" }; }
    if (mode === "month") return { a: T(new Date(y, m + off, 1)), b: T(new Date(y, m + off + 1, 1)), bin: 86400, per: "day" };
    return { a: T(new Date(y + off, 0, 1)), b: T(new Date(y + off + 1, 0, 1)), bin: 86400, per: "day" };
  }

  _hLabel(R, hp = this._hp) {
    const { mode, off } = hp, a = new Date(R.a * 1000), f = (d, o) => d.toLocaleDateString("de-DE", o);
    if (mode === "24h") return "Letzte 24 Stunden";
    if (mode === "day") return off === 0 ? "Heute" : off === -1 ? "Gestern" : f(a, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
    if (mode === "week") return `KW ${isoWeek(a)} · ${f(a, { day: "numeric", month: "short" })} – ${f(new Date((R.b - 1) * 1000), { day: "numeric", month: "short" })}`;
    if (mode === "month") return f(a, { month: "long", year: "numeric" });
    return String(a.getFullYear());
  }

  _hTicks(R, mode = this._hp.mode) {
    const out = [], a = new Date(R.a * 1000), pad = (n) => String(n).padStart(2, "0");
    if (mode === "24h" || mode === "day") { for (let t = R.a; t <= R.b + 1; t += 4 * 3600) out.push([t, pad(new Date(t * 1000).getHours()) + ":00"]); return out; }
    const days = Math.round((R.b - R.a) / 86400);
    if (mode === "week") { for (let i = 0; i < 7; i++) { const d = new Date(a.getFullYear(), a.getMonth(), a.getDate() + i); out.push([d.getTime() / 1000, d.toLocaleDateString("de-DE", { weekday: "short", day: "numeric" })]); } return out; }
    if (mode === "month") { for (let i = 0; i < days; i += 5) { const d = new Date(a.getFullYear(), a.getMonth(), 1 + i); out.push([d.getTime() / 1000, String(d.getDate())]); } return out; }
    for (let i = 0; i < 12; i++) { const d = new Date(a.getFullYear(), i, 1); out.push([d.getTime() / 1000, d.toLocaleDateString("de-DE", { month: "short" })]); }
    return out;
  }

  _hCtrl(R, hp = this._hp, pre = "hp", M = [["24h", "24 h"], ["day", "Tag"], ["week", "Woche"], ["month", "Monat"], ["year", "Jahr"]]) {
    const { mode, off } = hp;
    const seg = M.map(([k, l]) => `<button class="pb ${mode === k ? "sel" : ""}" data-act="${pre}-mode" data-v="${k}">${l}</button>`).join("");
    const nav = mode === "24h" ? "" : `<div class="pnav"><button class="pb" data-act="${pre}-nav" data-d="-1" aria-label="zurück">‹</button><span class="plabel">${esc(this._hLabel(R, hp))}</span><button class="pb" data-act="${pre}-nav" data-d="1" aria-label="weiter" ${off >= 0 ? "disabled" : ""}>›</button><button class="pb" data-act="${pre}-now" ${off === 0 ? "disabled" : ""}>Heute</button></div>`;
    return `<div class="pbar"><div class="pseg">${seg}</div>${nav}</div>`;
  }

  _houseSec() {
    const sensors = [...new Set(this._rooms().map((r) => r.temp).filter(Boolean))], out = this._outdoor();
    const R = this._hRange(), ids = [...sensors, out].filter(Boolean), tn = Date.now() / 1000, lim = Math.min(tn, R.b);
    const n = Math.ceil((R.b - R.a) / R.bin - 1e-9), key = `house:${this._hp.mode}:${R.a}`, ttl = R.b < tn ? 3600e3 : 300e3;
    const h = R.hist ? this._hist(key, ids, 0, false, { t0: R.a, t1: lim }, ttl) : this._stats(key, ids, R.a, R.b, R.per, ttl);
    const ctrl = this._hCtrl(R);
    if (!h) return this._sec("Haus-Temperatur", "mdi:home-thermometer", `<div class="rt ana">${ctrl}<div class="empty">Lade Verlauf …</div></div>`);
    // Mittelwert je Bin (volle Stunden bzw. Tage); Verlauf aus der History, lange Zeiträume aus den Langzeitstatistiken
    const bins = (id) => {
      const L = h[id]; if (!L?.length) return null;
      let arr;
      if (!R.hist) {
        arr = Array(n).fill(null);
        for (const s of L) { const i = Math.round((statT(s) - R.a) / R.bin); if (i >= 0 && i < n && s.mean != null) arr[i] = s.mean; }
      } else {
        const per = R.bin / 300, g = sample(numSeries(L), R.a, R.a + n * R.bin, n * per);
        arr = [];
        for (let i = 0; i < n; i++) { let sum = 0, c = 0; for (let j = 0; j < per; j++) { const k = i * per + j; if (R.a + k * 300 > lim || g[k] == null) continue; sum += g[k]; c++; } arr.push(c ? sum / c : null); }
      }
      return arr.some((v) => v != null) ? arr : null;
    };
    const arrs = sensors.map(bins).filter(Boolean), oarr = out ? bins(out) : null;
    if (!arrs.length) return this._sec("Haus-Temperatur", "mdi:home-thermometer", `<div class="rt ana">${ctrl}<div class="empty">${R.hist ? "Keine Verlaufsdaten" : "Keine Langzeitstatistik für diese Sensoren im Zeitraum"}</div></div>`);
    const avg = avgBins(arrs);
    const pts = (arr) => arr.map((v, i) => { if (v == null) return null; const s = R.a + i * R.bin, e = Math.max(s, Math.min(s + R.bin, lim)); return [(s + e) / 2, v]; });
    const mean = (arr) => { const v = (arr || []).filter((x) => x != null); return v.length ? v.reduce((p, q) => p + q, 0) / v.length : NaN; };
    const vals = avg.filter((v) => v != null), now = (ids2) => mean(ids2.map((id) => this._num(id)).filter((x) => !isNaN(x)));
    const T1 = (v) => (isNaN(v) ? "–" : `${de(v, 1)}<small>°</small>`);
    const lines = [{ pts: pts(avg), color: "#fb923c", w: 2.5, fill: true }];
    if (oarr) lines.push({ pts: pts(oarr), color: "#38bdf8", w: 2 });
    const tiles = this._stat("mdi:home-thermometer", "#fb923c", T1(now(sensors)), "Haus jetzt") + this._stat("mdi:chart-line-variant", "#fb923c", T1(mean(avg)), "Haus Ø") +
      this._stat("mdi:arrow-down", "#60a5fa", T1(Math.min(...vals)), "Haus min") + this._stat("mdi:arrow-up", "#f87171", T1(Math.max(...vals)), "Haus max") +
      (out ? this._stat("mdi:sun-thermometer", "#38bdf8", T1(now([out])), "Außen jetzt") + this._stat("mdi:chart-line-variant", "#38bdf8", T1(mean(oarr)), "Außen Ø") : "");
    const hint = R.bin === 3600 ? "Stundenmittel" : "Tagesmittel";
    return this._sec("Haus-Temperatur", "mdi:home-thermometer", `<div class="rt ana">${ctrl}<div class="tvals">${tiles}</div>` +
      `<div class="chist">${this._svg({ t0: R.a, t1: R.b, lines, h: 210, ticks: this._hTicks(R) })}</div>` +
      this._legend([{ c: "#fb923c", t: `Ø ${arrs.length} Raumsensoren (${hint})` }, ...(oarr ? [{ c: "#38bdf8", t: "Außentemperatur" }] : [])]) +
      (out && !oarr ? `<div class="note">Für den Außensensor (${esc(out)}) liegen im Zeitraum keine Daten vor.</div>` : "") +
      (!out ? `<div class="note">Keine Außentemperatur gefunden – in der Karte <b>outdoor: sensor.…</b> eintragen.</div>` : "") + `</div>`);
  }

  /* ---------- Analyse: Lernen & Backup ---------- */
  _dataSec() {
    const rooms = this._rooms().filter((r) => this._learn[r.name]?.length);
    const rows = rooms.map((r) => {
      const a = this._learn[r.name], n = a.length;
      return `<div class="crow" style="--cc:${n >= 3 ? "#34d399" : "#8b91a1"}"><span class="dot"></span><span class="cn">${esc(r.name)}</span>
        <span class="cs">${n >= 3 ? `Nachheizen ≈ ${fmtDur(median(a))}` : "lernt noch …"}</span><span class="cm">${n} ${n === 1 ? "Beobachtung" : "Beobachtungen"} · zuletzt ${fmtDur(a[n - 1])}</span></div>`;
    }).join("");
    return this._sec("Lernen & Backup", "mdi:school-outline", `<div class="rt ana">
      <div class="note"><b>Nachheizdauer:</b> Gemessen wird die Zeit, bis ein Raum nach einem Sprung auf ≥ ${de(this._config.short_gap, 0)} K unter Soll wieder bis 0,3 K an den Soll herankommt. Ab drei Beobachtungen zeigt das Dashboard den Median. Es wird nichts automatisch verstellt. Beobachtet wird nur, solange dieses Dashboard geöffnet ist; gespeichert wird in deinem Home-Assistant-Benutzerprofil.</div>
      <div class="cwrap">${rows || '<div class="empty">Noch keine Beobachtungen.</div>'}</div>
      <div class="acts"><button class="btn" data-act="bk-export">${icon("mdi:download")}Backup exportieren</button><button class="btn" data-act="bk-import">${icon("mdi:upload")}Backup importieren</button><button class="btn" data-act="bk-reset">${icon("mdi:delete-outline")}Gelerntes zurücksetzen</button></div></div>`);
  }

  _analysis() { return this._heatingSec() + this._checkSec() + this._valveSec() + this._houseSec() + this._dataSec(); }

  // Gleicht das DOM nur dort ab, wo sich etwas geändert hat (kein Neuaufbau, kein Flackern, Scrollposition bleibt)
  _morph(el, html) {
    if (!el || el._h === html) return;
    el._h = html;
    const t = document.createElement("template"); t.innerHTML = html;
    const sync = (a, b) => {
      for (const at of [...a.attributes]) if (!b.hasAttribute(at.name)) a.removeAttribute(at.name);
      for (const at of b.attributes) if (a.getAttribute(at.name) !== at.value) a.setAttribute(at.name, at.value);
      diff(a, b);
    };
    const diff = (a, b) => {
      const x = [...a.childNodes], y = [...b.childNodes];
      if (x.length !== y.length) { a.replaceChildren(...y); return; }
      x.forEach((n, i) => {
        const m = y[i];
        if (n.nodeType !== m.nodeType || n.nodeName !== m.nodeName) n.replaceWith(m);
        else if (n.nodeType === 3) { if (n.data !== m.data) n.data = m.data; }
        else sync(n, m);
      });
    };
    diff(el, t.content);
  }

  _render(force = false) {
    if (!this._hass || !this._config || !this.shadowRoot) return;
    if (!force) {   // Sensoren melden sich teils jede Sekunde – nicht öfter als nötig neu zeichnen
      const wait = 800 - (Date.now() - (this._lastR || 0));
      if (wait > 0) { if (!this._rT) this._rT = setTimeout(() => { this._rT = null; this._render(); }, wait + 20); return; }
    }
    const ana = this._floor === "ana";
    const sig = this._ids().map((id) => { const s = this._st(id); return s ? s.state + s.last_updated : "-"; }).join("|") + this._floor + JSON.stringify(this._pending) + `|${this._hrev}|${this._lrev}|${this._hp.mode}${this._hp.off}|${this._vp.mode}${this._vp.off}|${[...this._open].join(",")}`;
    if (!force && sig === this._sig) return;
    this._sig = sig; this._lastR = Date.now();

    const r = this.shadowRoot, fl = this._config.floors;
    const all = this._floor === "all" || ana;
    const sel = all ? fl.map((f, i) => [f, i]) : [[fl[Number(this._floor)], Number(this._floor)]].filter((x) => x[0]);
    const hot = (f) => f.rooms.some((x) => (x.windows || []).some((w) => { const k = this._window(w).k; return (k === "open" || k === "tilt") && ["heat", "cool"].includes(this._kind(this._st(x.climate))); }));
    const tabs = [`<button class="tab ${this._floor === "all" ? "sel" : ""}" data-act="floor" data-v="all">${icon("mdi:home-city-outline")}<span>Alle</span></button>`,
      ...fl.map((f, i) => `<button class="tab ${String(i) === String(this._floor) ? "sel" : ""}" data-act="floor" data-v="${i}">${icon(f.icon || "mdi:home")}<span>${esc(f.short || f.name)}</span>${hot(f) ? '<i class="tdot"></i>' : ""}</button>`),
      `<button class="tab ${ana ? "sel" : ""}" data-act="floor" data-v="ana">${icon("mdi:chart-line")}<span>Analyse</span>${this._alert() ? '<i class="tdot"></i>' : ""}</button>`].join("");
    const body = sel.map(([f]) => `
      <section class="floor">
        ${this._floor === "all" ? `<div class="fl">${icon(f.icon || "mdi:home")}<span>${esc(f.name)}</span></div>` : ""}
        <div class="rgrid">${f.rooms.map((x) => this._tile(x)).join("")}</div>
      </section>`).join("");

    if (!r.querySelector(".wrap")) {
      r.innerHTML = `<style>${STYLE}</style><div class="wrap"><div class="head"><div class="tabs"></div><div class="sum"></div></div><div class="body"></div></div>`;
    }
    const ts = this._config.therme_show || "none";
    const showT = this._config.therme && ts !== "none" && (this._floor === "all" ? ts !== "floors" : ts !== "all");
    const bodyHtml = ana ? this._analysis() : (showT ? `<div class="rgrid thermerow">${this._therme()}</div>` : "") + body;
    this._morph(r.querySelector(".tabs"), tabs);
    this._morph(r.querySelector(".sum"), this._summary(sel.map((x) => x[0])));
    this._morph(r.querySelector(".body"), bodyHtml);
    if (this._resetScroll) r.querySelector(".body").scrollTop = 0;
    this._resetScroll = false;
    requestAnimationFrame(() => this._fit());
  }

  _backup(act) {
    if (act === "bk-export") {
      const blob = new Blob([JSON.stringify({ type: "mg-climate-backup", version: 1, exported: new Date().toISOString(), learn: this._learn }, null, 2)], { type: "application/json" });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `klima-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } else if (act === "bk-import") {
      const inp = document.createElement("input"); inp.type = "file"; inp.accept = "application/json,.json";
      inp.onchange = async () => {
        try {
          const j = JSON.parse(await inp.files[0].text());
          if (j?.type !== "mg-climate-backup" || !isObj(j.learn)) throw new Error("kein Klima-Backup");
          const n = this._mergeLearn(j.learn, true); this._saveLearn();
          alert(`Backup eingespielt: ${n} Beobachtungen.`);
        } catch (e) { alert("Backup konnte nicht gelesen werden: " + e.message); }
      };
      inp.click();
    } else if (act === "bk-reset") {
      if (confirm("Alle gelernten Nachheizdauern löschen?")) { this._learn = {}; this._ep = {}; this._lrev++; this._saveLearn(); this._render(true); }
    }
  }

  _click(e) {
    const el = e.composedPath().find((n) => n.dataset && n.dataset.act);
    if (!el) return;
    e.stopPropagation();
    const { act, entity } = el.dataset;
    if (act === "floor") {
      this._resetScroll = true;
      this._floor = el.dataset.v;
      this._render(true);
    } else if (act === "rowtoggle") {
      const n = el.dataset.room;
      this._open.has(n) ? this._open.delete(n) : this._open.add(n);
      this._render(true);
    } else if (/^[hv]p-/.test(act)) {
      const key = act[0] === "v" ? "_vp" : "_hp", cur = this[key], what = act.slice(3);
      if (what === "mode") this[key] = { mode: el.dataset.v, off: 0 };
      else if (what === "nav") this[key] = { ...cur, off: Math.min(0, cur.off + Number(el.dataset.d)) };
      else if (what === "now") this[key] = { ...cur, off: 0 };
      this._render(true);
    } else if (act.startsWith("bk-")) {
      this._backup(act);
    } else if (act === "more" && entity) {
      const ev = new Event("hass-more-info", { bubbles: true, composed: true });
      ev.detail = { entityId: entity }; this.dispatchEvent(ev);
    } else if (act === "tset" && entity) {
      const c = this._st(entity); if (!c) return;
      const a = c.attributes, step = a.target_temp_step || 0.5;
      const cur = this._pending[entity]?.value ?? a.temperature;
      let v = Math.round((cur + Number(el.dataset.d) * step) / step) * step;
      if (a.min_temp != null) v = Math.max(a.min_temp, v);
      if (a.max_temp != null) v = Math.min(a.max_temp, v);
      const p = this._pending[entity] || {};
      clearTimeout(p.timer);
      p.value = v;
      p.timer = setTimeout(() => {           // kurz warten, damit mehrere Klicks ein Aufruf werden
        this._hass.callService("climate", "set_temperature", { entity_id: entity, temperature: v });
        setTimeout(() => { delete this._pending[entity]; this._render(true); }, 1500);
      }, 700);
      this._pending[entity] = p;
      this._render(true);
    }
  }
}

if (!customElements.get("mg-climate-dashboard")) customElements.define("mg-climate-dashboard", MgClimateDashboard);
if (!window.customCards.some((c) => c.type === "mg-climate-dashboard"))
  window.customCards.push({ type: "mg-climate-dashboard", name: "MG Klima & Heizung", description: "Heizung, Klima, Fenster, Temperatur und Feuchte pro Raum im Glow-Stil" });
console.info(`%c MG KLIMA %c ${VERSION} `, "background:#f7b733;color:#111;font-weight:700", "background:#14171e;color:#f7b733");
