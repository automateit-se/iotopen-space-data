#!/usr/bin/env node
// Rymddata till IoT Open: satellitvärden som vilken sensor som helst.
//
//  - Solinstrålning från vädersatelliter (Open-Meteo Satellite Radiation API, ingen nyckel): global, direkt och
//    diffus instrålning i W/m², timvis, för en punkt.
//  - Brandhärdar från NASA FIRMS (VIIRS, 375 m, nära realtid; gratis MAP_KEY): antal härdar i Sverige senaste
//    dygnet, den intensivaste i msg.
//
// Skapar en enhet med funktionerna i installationen första gången, fyller historiken bakåt (DAYS dygn) och
// publicerar sedan bara nya värden. Kör det varje timme (cron), eller med --loop.
// Node 22 eller senare, inga beroenden.
//
//   IOT_KEY=<api-nyckel> IID=<installation> LAT=57.78 LON=14.16 PLACE=Jönköping node rymddata.mjs
//   (valfritt: FIRMS_KEY=<map key>, DAYS=7, LYNX=https://lynx.iotopen.se, --loop)

const env = process.env;
const LYNX = (env.LYNX || 'https://lynx.iotopen.se').replace(/\/$/, '');
const KEY = env.IOT_KEY;
const IID = Number(env.IID);
const LAT = Number(env.LAT ?? 57.78);
const LON = Number(env.LON ?? 14.16);
const PLACE = env.PLACE || 'Jönköping';
const DAYS = Math.min(Math.max(Number(env.DAYS ?? 7), 0), 30);
const FIRMS_KEY = env.FIRMS_KEY || '';
const SWEDEN = '10.5,55.0,24.5,69.5'; // väst, syd, öst, nord
if (!KEY || !IID) {
  console.error('Ange IOT_KEY och IID (installationens id).');
  process.exit(2);
}

const slug = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const BASE = `obj/space/${slug(PLACE)}`;
const RADIATION = [
  ['shortwave_radiation', 'ghi', 'Solinstrålning global (satellit)'],
  ['direct_radiation', 'direct', 'Solinstrålning direkt (satellit)'],
  ['diffuse_radiation', 'diffuse', 'Solinstrålning diffus (satellit)'],
];
const FIRE_TOPIC = 'obj/space/firms/sweden/count';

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

/** The device and its functions, made the first time (found again by their metadata). */
async function ensureObjects() {
  const devices = await api('GET', `/devicex/${IID}`);
  let dev = devices.find((d) => d.meta?.['space.place'] === slug(PLACE));
  if (!dev) {
    dev = await api('POST', `/devicex/${IID}`, {
      type: 'satellite',
      installation_id: IID,
      meta: { name: `Rymddata ${PLACE}`, 'space.place': slug(PLACE), 'space.source': 'Open-Meteo satellite radiation, NASA FIRMS', latitude: String(LAT), longitude: String(LON) },
    });
    console.log(`skapade enheten ${dev.meta.name} (${dev.id})`);
  }
  const fns = await api('GET', `/functionx/${IID}`);
  const want = [
    ...RADIATION.map(([, key, name]) => ({
      topic: `${BASE}/${key}`,
      type: 'solar_radiation',
      meta: { name, unit: 'W/m²', format: '%d W/m²', 'dashboard.chart': `Solinstrålning ${PLACE} (satellit)`, ...(key === 'ghi' ? { 'dashboard.widget': 'value', 'dashboard.icon': 'sun', 'dashboard.color': '#ca8a04' } : {}) },
    })),
    ...(FIRMS_KEY ? [{ topic: FIRE_TOPIC, type: 'fire_count', meta: { name: 'Brandhärdar i Sverige, senaste dygnet (satellit)', format: '%d', 'dashboard.widget': 'value', 'dashboard.icon': 'alert', 'dashboard.color': '#dc2626' } }] : []),
  ];
  for (const w of want) {
    if (fns.some((f) => f.meta?.topic_read === w.topic)) continue;
    const f = await api('POST', `/functionx/${IID}`, { type: w.type, installation_id: IID, meta: { ...w.meta, topic_read: w.topic, device_id: String(dev.id) } });
    console.log(`skapade funktionen ${f.meta.name} (${f.id})`);
  }
}

/** The latest time each topic has a value in IoT Open (so only newer values are sent). */
async function latest(topics) {
  const status = (await api('GET', `/status/${IID}`)) || [];
  return Object.fromEntries(topics.map((t) => [t, Math.max(0, ...status.filter((s) => s.topic === t).map((s) => s.timestamp || 0))]));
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
    const timer = setTimeout(() => reject(new Error('MQTT: inget svar')), 15000);
    ws.onerror = () => reject(new Error('MQTT: kunde inte ansluta'));
    ws.onopen = () => ws.send(pkt(0x10, Buffer.concat([str('MQTT'), Buffer.from([4, 0xc2, 0, 60]), str(`rymddata-${process.pid}`), str(KEY), str(KEY)])));
    ws.onmessage = (e) => {
      const b = Buffer.from(e.data);
      if (b[0] !== 0x20) return;
      clearTimeout(timer);
      if (b[3] !== 0) return reject(new Error(`MQTT: nekad (${b[3]})`));
      resolve({
        publish: (topic, value, timestamp, msg = '') => ws.send(pkt(0x30, Buffer.concat([str(`${clientId}/${topic}`), Buffer.from(JSON.stringify({ value, timestamp, ...(msg ? { msg } : {}) }))]))),
        close: () => new Promise((r) => setTimeout(() => (ws.close(), r()), 1500)),
      });
    };
  });
}

// ---- the sources ------------------------------------------------------------------------------------------

async function radiation() {
  const q = new URLSearchParams({ latitude: LAT, longitude: LON, hourly: RADIATION.map(([v]) => v).join(','), models: 'satellite_radiation_seamless', past_days: String(DAYS), forecast_days: '1', timeformat: 'unixtime' }); // forecast_days 1: today too, up to the latest hour the satellites have
  const res = await fetch(`https://satellite-api.open-meteo.com/v1/archive?${q}`);
  if (!res.ok) throw new Error(`Open-Meteo: HTTP ${res.status}`);
  const d = await res.json();
  const out = [];
  d.hourly.time.forEach((t, i) => {
    if (t > Date.now() / 1000) return;
    for (const [v, key] of RADIATION) {
      const x = d.hourly[v][i];
      if (x !== null && x !== undefined) out.push({ topic: `${BASE}/${key}`, value: Math.round(x), timestamp: t });
    }
  });
  return out;
}

async function fires() {
  const res = await fetch(`https://firms.modaps.eosdis.nasa.gov/api/area/csv/${FIRMS_KEY}/VIIRS_NOAA20_NRT/${SWEDEN}/1`);
  const text = await res.text();
  if (!res.ok || !text.startsWith('latitude')) throw new Error(`NASA FIRMS: ${text.slice(0, 100)}`);
  const [head, ...rows] = text.trim().split('\n');
  const cols = head.split(',');
  const list = rows.filter(Boolean).map((r) => Object.fromEntries(r.split(',').map((v, i) => [cols[i], v])));
  const top = list.sort((a, b) => Number(b.frp) - Number(a.frp))[0];
  const msg = top ? `Intensivast: ${Number(top.latitude).toFixed(3)}, ${Number(top.longitude).toFixed(3)}, ${top.frp} MW (${top.acq_date} ${top.acq_time} UTC)` : 'Inga härdar';
  return { topic: FIRE_TOPIC, value: list.length, timestamp: Math.floor(Date.now() / 1000), msg };
}

// ---- once / loop --------------------------------------------------------------------------------------------

async function once() {
  const inst = await api('GET', `/installation/${IID}`);
  await ensureObjects();
  const values = await radiation();
  const since = await latest([...new Set(values.map((v) => v.topic))]);
  const fresh = values.filter((v) => v.timestamp > (since[v.topic] || 0));
  const client = await mqtt(inst.client_id);
  for (const v of fresh) {
    client.publish(v.topic, v.value, v.timestamp);
    await new Promise((r) => setTimeout(r, 5));
  }
  console.log(`solinstrålning: ${fresh.length} nya värden (${values.length} hämtade)`);
  if (FIRMS_KEY) {
    try {
      const f = await fires();
      client.publish(f.topic, f.value, f.timestamp, f.msg);
      console.log(`brandhärdar i Sverige senaste dygnet: ${f.value} (${f.msg})`);
    } catch (e) {
      console.error(String(e.message || e));
    }
  }
  await client.close();
}

if (process.argv.includes('--loop')) {
  for (;;) {
    await once().catch((e) => console.error(String(e.message || e)));
    await new Promise((r) => setTimeout(r, 3600 * 1000));
  }
} else {
  await once().catch((e) => {
    console.error(String(e.message || e));
    process.exit(1);
  });
}
