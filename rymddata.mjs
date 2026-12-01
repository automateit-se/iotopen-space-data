#!/usr/bin/env node
// Rymddata till IoT Open: satellitvärden som vilken sensor som helst.
//
//  - Solinstrålning från vädersatelliter (Open-Meteo Satellite Radiation API, ingen nyckel): global, direkt och
//    diffus instrålning i W/m², timvis, för en eller flera platser.
//  - Heta punkter från NASA FIRMS (VIIRS NOAA-20, 375 m; gratis MAP_KEY): antal per dygn i en rektangel över Sverige
//    med omnejd, den intensivaste i msg. Mest industri (stålverk, smältverk, cementfabriker), och bränder.
//
// Skapar enheter och funktioner i installationen första gången, fyller historiken bakåt (från START, annars DAYS
// dygn) och publicerar sedan bara nya värden. Kör det varje timme (cron), eller med --loop.
// Node 22 eller senare, inga beroenden.
//
//   IOT_KEY=<api-nyckel> IID=<installation> SITES="Tyresö:59.244:18.229;Hunnebostrand:58.442:11.304" \
//     START=2026-06-19 FIRMS_KEY=<map key> node rymddata.mjs
//   (en plats: PLACE=Jönköping LAT=57.78 LON=14.16; valfritt: DAYS=7, LYNX=https://lynx.iotopen.se, --loop)

const env = process.env;
const LYNX = (env.LYNX || 'https://lynx.iotopen.se').replace(/\/$/, '');
const KEY = env.IOT_KEY;
const IID = Number(env.IID);
const FIRMS_KEY = env.FIRMS_KEY || '';
const SWEDEN = '10.5,55.0,24.5,69.5'; // väst, syd, öst, nord
const DAY = 86400;
if (!KEY || !IID) {
  console.error('Ange IOT_KEY och IID (installationens id).');
  process.exit(2);
}

const slug = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const ymd = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const nowS = () => Math.floor(Date.now() / 1000);

/** The places: SITES="Name:lat:lon;Name:lat:lon", or PLACE/LAT/LON. */
export function sites(e = env) {
  const list = String(e.SITES || '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [name, lat, lon] = s.split(':');
      return { name: name.trim(), lat: Number(lat), lon: Number(lon) };
    });
  const out = list.length ? list : [{ name: e.PLACE || 'Jönköping', lat: Number(e.LAT ?? 57.78), lon: Number(e.LON ?? 14.16) }];
  for (const s of out) if (!s.name || !Number.isFinite(s.lat) || !Number.isFinite(s.lon)) throw new Error(`Platsen går inte att läsa: ${JSON.stringify(s)}`);
  return out;
}

/** The first day of the history (unix seconds, 00:00 UTC): START, else DAYS days back. */
function startDay() {
  if (env.START && /^\d{4}-\d{2}-\d{2}$/.test(env.START)) return Date.parse(`${env.START}T00:00:00Z`) / 1000;
  const days = Math.min(Math.max(Number(env.DAYS ?? 7), 0), 400);
  return Math.floor(nowS() / DAY) * DAY - days * DAY;
}

const RADIATION = [
  ['shortwave_radiation', 'ghi', 'global'],
  ['direct_radiation', 'direct', 'direkt'],
  ['diffuse_radiation', 'diffuse', 'diffus'],
];
// one colour per place (in SITES order), the same in every graph, readable on light and dark backgrounds
const PLACE_COLORS = ['#f59e0b', '#38bdf8', '#a78bfa', '#4ade80', '#f472b6', '#f87171'];
const and = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} och ${names.at(-1)}`);
const HOT_TOPIC = 'obj/space/firms/hotspots/day'; // one value per whole day (UTC), at 12:00
const OLD_FIRE_TOPIC = 'obj/space/firms/sweden/count'; // before: days, then the last 24 h every hour
const HOT_META = {
  name: 'Heta punkter, Sverige med omnejd, per dygn (satellit)',
  unit: 'st',
  format: '%d st',
  description: 'Bildpunkter (375 m) som satelliten ser som mycket varmare än omgivningen, per dygn, i en rektangel över Sverige med delar av grannländerna. Mest stålverk, smältverk och cementfabriker som syns nästan varje dygn; bränder ger flera punkter var.',
  'dashboard.widget': 'chart',
  'dashboard.icon': 'signal',
  'dashboard.color': '#f97316',
};

// ---- IoT Open REST -------------------------------------------------------------------------------------------

async function api(method, path, body) {
  const res = await fetch(`${LYNX}/api/v2${path}`, {
    method,
    headers: { 'X-API-Key': KEY, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

/** A device found by its space.place, or made. */
async function device(devices, place, meta) {
  let dev = devices.find((d) => d.meta?.['space.place'] === place);
  if (!dev) {
    dev = await api('POST', `/devicex/${IID}`, { type: 'satellite', installation_id: IID, meta: { ...meta, 'space.place': place } });
    devices.push(dev);
    console.log(`skapade enheten ${dev.meta.name} (${dev.id})`);
  }
  return dev;
}

/** The devices and functions, made the first time (found again by their topics). */
async function ensureObjects(places) {
  const devices = await api('GET', `/devicex/${IID}`);
  const fns = await api('GET', `/functionx/${IID}`);
  const want = [];
  const together = and(places.map((p) => p.name));
  for (const [i, p] of places.entries()) {
    const dev = await device(devices, slug(p.name), { name: `Rymddata ${p.name}`, 'space.source': 'Open-Meteo satellite radiation', latitude: String(p.lat), longitude: String(p.lon) });
    for (const [, key, word] of RADIATION) {
      want.push({
        dev,
        topic: `obj/space/${slug(p.name)}/${key}`,
        type: 'solar_radiation',
        meta: {
          name: `Solinstrålning ${word} ${p.name} (satellit)`,
          unit: 'W/m²',
          format: '%d W/m²',
          // a graph per kind (global, direkt, diffus) with every place in it, each place in its own colour
          'dashboard.chart': `Solinstrålning ${word}, ${together} (satellit)`,
          'dashboard.color': PLACE_COLORS[i % PLACE_COLORS.length],
          ...(key === 'ghi' ? { 'dashboard.widget': 'value', 'dashboard.icon': 'sun' } : {}),
        },
      });
    }
  }
  let hot = !!FIRMS_KEY;
  if (FIRMS_KEY) {
    const dev = await device(devices, 'sverige', { name: 'Rymddata Sverige', 'space.source': 'NASA FIRMS VIIRS NOAA-20' });
    // the function from before the topic change gets the new topic and name, keeping its id (and the dashboard's widget)
    const old = fns.find((f) => f.meta?.topic_read === OLD_FIRE_TOPIC);
    if (old && !fns.some((f) => f.meta?.topic_read === HOT_TOPIC)) {
      try {
        const f = await api('PUT', `/functionx/${IID}/${old.id}`, { ...old, type: 'hotspot_count', meta: { ...old.meta, ...HOT_META, topic_read: HOT_TOPIC } });
        Object.assign(old, f);
        console.log(`flyttade funktionen ${f.meta.name} (${f.id}) till ${HOT_TOPIC}`);
      } catch (e) {
        // e.g. a key that may create functions but not change them: no second function, and no hot spots, until it is moved
        console.error(`Funktionen ${old.id} kunde inte flyttas till ${HOT_TOPIC} (${e.message}). Ändra dess topic_read till ${HOT_TOPIC} i IoT Open, eller ge API-nyckeln rätt att ändra funktioner. Heta punkter hoppas över tills dess.`);
        hot = false;
      }
    }
    if (hot) want.push({ dev, topic: HOT_TOPIC, type: 'hotspot_count', meta: HOT_META });
  }
  for (const w of want) {
    if (fns.some((f) => f.meta?.topic_read === w.topic)) continue;
    const f = await api('POST', `/functionx/${IID}`, { type: w.type, installation_id: IID, meta: { ...w.meta, topic_read: w.topic, device_id: String(w.dev.id) } });
    fns.push(f);
    console.log(`skapade funktionen ${f.meta.name} (${f.id})`);
  }
  return { hot };
}

/** The latest time each topic has a value in IoT Open (so only newer values are sent). */
async function latest() {
  const status = (await api('GET', `/status/${IID}`)) || [];
  const out = {};
  for (const s of status) out[s.topic] = Math.max(out[s.topic] || 0, s.timestamp || 0);
  return out;
}

// ---- MQTT over WebSocket (IoT Open: user and password are the API key) --------------------------------------

function mqtt(clientId) {
  const str = (s) => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]); };
  const len = (n) => { const o = []; do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; o.push(d); } while (n); return Buffer.from(o); };
  const pkt = (h, body) => Buffer.concat([Buffer.from([h]), len(body.length), body]);
  const url = LYNX.replace(/^http/, 'ws') + '/mqtt';
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, 'mqtt');
    ws.binaryType = 'arraybuffer';
    let open = false;
    const timer = setTimeout(() => reject(new Error('MQTT: inget svar')), 15000);
    const ping = setInterval(() => open && ws.send(Buffer.from([0xc0, 0])), 30000);
    ws.onerror = () => reject(new Error('MQTT: kunde inte ansluta'));
    ws.onclose = () => { open = false; clearInterval(ping); };
    ws.onopen = () => ws.send(pkt(0x10, Buffer.concat([str('MQTT'), Buffer.from([4, 0xc2, 0, 60]), str(`rymddata-${process.pid}`), str(KEY), str(KEY)])));
    ws.onmessage = (e) => {
      const b = Buffer.from(e.data);
      if (b[0] !== 0x20) return;
      clearTimeout(timer);
      if (b[3] !== 0) return reject(new Error(`MQTT: nekad (${b[3]})`));
      open = true;
      resolve({
        publish(topic, value, timestamp, msg = '') {
          // a closed connection stops the run: the next one goes on from what IoT Open has
          if (!open) throw new Error('MQTT: anslutningen stängdes');
          ws.send(pkt(0x30, Buffer.concat([str(`${clientId}/${topic}`), Buffer.from(JSON.stringify({ value, timestamp, ...(msg ? { msg } : {}) }))])));
        },
        close: () => new Promise((r) => setTimeout(() => (clearInterval(ping), ws.close(), r()), 1500)),
      });
    };
  });
}

// ---- the sources ------------------------------------------------------------------------------------------

/** fetch with up to three more tries on a dropped connection or a server error (2, 4, 8 s apart). */
async function get(url) {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (res.status < 500 || i >= 3) return res;
    } catch (e) {
      if (i >= 3) throw e;
    }
    await new Promise((r) => setTimeout(r, 2000 * 2 ** i));
  }
}

/** Hourly solar radiation for a place from `from` (unix s) to now, a month at a time. */
async function radiation(p, from) {
  const out = [];
  const today = Math.floor(nowS() / DAY) * DAY;
  for (let a = from; a <= today; a += 31 * DAY) {
    const b = Math.min(a + 30 * DAY, today);
    const q = new URLSearchParams({ latitude: p.lat, longitude: p.lon, hourly: RADIATION.map(([v]) => v).join(','), models: 'satellite_radiation_seamless', start_date: ymd(a), end_date: ymd(b), timeformat: 'unixtime' });
    const res = await get(`https://satellite-api.open-meteo.com/v1/archive?${q}`);
    if (!res.ok) throw new Error(`Open-Meteo ${p.name}: HTTP ${res.status} ${(await res.text()).slice(0, 120)}`);
    const d = await res.json();
    d.hourly.time.forEach((t, i) => {
      if (t > nowS()) return;
      for (const [v, key] of RADIATION) {
        const x = d.hourly[v][i];
        if (x !== null && x !== undefined) out.push({ topic: `obj/space/${slug(p.name)}/${key}`, value: Math.round(x), timestamp: t });
      }
    });
  }
  return out;
}

const csvRows = (text) => {
  const [head, ...rows] = text.trim().split('\n');
  const cols = head.split(',');
  return rows.filter(Boolean).map((r) => Object.fromEntries(r.split(',').map((v, i) => [cols[i], v])));
};
const strongest = (list) => {
  const top = [...list].sort((a, b) => Number(b.frp) - Number(a.frp))[0];
  return top ? `Intensivast: ${Number(top.latitude).toFixed(3)}, ${Number(top.longitude).toFixed(3)}, ${top.frp} MW (${top.acq_date} ${top.acq_time} UTC)` : 'Inga heta punkter';
};

async function firms(source, days, date = '') {
  const res = await get(`https://firms.modaps.eosdis.nasa.gov/api/area/csv/${FIRMS_KEY}/${source}/${SWEDEN}/${days}${date ? `/${date}` : ''}`);
  const text = await res.text();
  if (!res.ok || !text.startsWith('latitude')) throw new Error(`NASA FIRMS ${source}: ${text.slice(0, 100)}`);
  return csvRows(text);
}

/**
 * Hot spots per whole day from `from`, one value per day at 12:00 UTC, so that a day's bar is its count. A day is sent
 * once, 6 h after it ended (UTC), when the satellite's passes have reached FIRMS.
 * Older days come from the standard processing (SP), recent ones from near real time (NRT), as FIRMS has them.
 */
export async function hotspots(from, since) {
  const avail = csvRows(await (await get(`https://firms.modaps.eosdis.nasa.gov/api/data_availability/csv/${FIRMS_KEY}/ALL`)).text());
  const range = (id) => avail.find((r) => r.data_id === id);
  const sp = range('VIIRS_NOAA20_SP');
  const nrt = range('VIIRS_NOAA20_NRT');
  const out = [];
  const yesterday = Math.floor((nowS() - 6 * 3600) / DAY) * DAY - DAY; // the latest whole day, 6 h after its end
  const first = Math.max(from, Math.floor(since / DAY) * DAY + (since ? DAY : 0));
  for (let a = first; a <= yesterday; a += 5 * DAY) {
    const days = Math.min(5, (yesterday - a) / DAY + 1); // FIRMS takes 1-5 days per call
    const source = sp && ymd(a) <= sp.max_date ? 'VIIRS_NOAA20_SP' : nrt ? 'VIIRS_NOAA20_NRT' : null;
    if (!source) break;
    const rows = await firms(source, days, ymd(a));
    for (let d = 0; d < days; d++) {
      const day = ymd(a + d * DAY);
      const list = rows.filter((r) => r.acq_date === day);
      out.push({ topic: HOT_TOPIC, value: list.length, timestamp: a + d * DAY + DAY / 2, msg: strongest(list) });
    }
  }
  return out;
}

// ---- once / loop --------------------------------------------------------------------------------------------

async function once() {
  const places = sites();
  const from = startDay();
  const inst = await api('GET', `/installation/${IID}`);
  const { hot } = await ensureObjects(places);
  const since = await latest();
  const client = await mqtt(inst.client_id);
  try {
    for (const p of places) {
      const values = await radiation(p, from);
      const fresh = values.filter((v) => v.timestamp > (since[v.topic] || 0)).sort((a, b) => a.timestamp - b.timestamp);
      for (const v of fresh) {
        client.publish(v.topic, v.value, v.timestamp);
        await new Promise((r) => setTimeout(r, 5));
      }
      console.log(`solinstrålning ${p.name}: ${fresh.length} nya värden (${values.length} hämtade från ${ymd(from)})`);
    }
    if (hot) {
      try {
        const list = await hotspots(from, since[HOT_TOPIC] || 0);
        for (const f of list) {
          client.publish(f.topic, f.value, f.timestamp, f.msg);
          await new Promise((r) => setTimeout(r, 5));
        }
        const last = list[list.length - 1];
        console.log(last ? `heta punkter: ${list.length} nya dygn, ${ymd(last.timestamp)} ${last.value} (${last.msg})` : 'heta punkter: inget nytt helt dygn');
      } catch (e) {
        console.error(`NASA FIRMS: ${e.message || e}${e.cause ? ` (${e.cause.code || e.cause.message || e.cause})` : ''}`);
      }
    }
  } finally {
    await client.close();
  }
}

if (process.argv.includes('--loop')) {
  for (;;) {
    await once().catch((e) => console.error(String(e.message || e)));
    await new Promise((r) => setTimeout(r, 3600 * 1000));
  }
} else if (!process.env.RYMDDATA_NO_RUN) {
  await once().catch((e) => {
    console.error(String(e.message || e));
    process.exit(1);
  });
}
