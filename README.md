# Satellite data to IoT Open

Space data as any other sensor in [IoT Open](https://iotopen.se): satellite values become functions in an
installation, next to the ground sensors, with the same history, permissions and dashboards (for example
[IoT Open Dashboard](https://github.com/automateit-se/iotopen-dashboard)).

`rymddata.mjs` is one file for Node.js 22 or later, without dependencies. Function names are in Swedish.

## Sources

| Source | What | Resolution | Key |
|---|---|---|---|
| [Open-Meteo Satellite Radiation API](https://open-meteo.com/en/docs/satellite-radiation-api) | global, direct and diffuse solar radiation (W/m²), hourly, for one or more places; history from about March 2026 | a few km | none |
| [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/) (VIIRS NOAA-20) | fire hotspots in Sweden: the count per day back in time (standard processing, then near real time), and the last 24 h now; the most intense one in `msg` | 375 m | free `MAP_KEY` (optional) |

Solar radiation fits the energy case: the satellite's view next to the site's own solar production. Fire hotspots fit
rescue services and preparedness.

## What it does

1. Creates, the first time, a device *Rymddata &lt;place&gt;* (type `satellite`) per place, with the functions
   *Solinstrålning global / direkt / diffus &lt;place&gt; (satellit)*: type `solar_radiation`, `W/m²`, topics
   `obj/space/<place>/ghi`, `/direct`, `/diffuse`. They show up on the dashboard at once:
   - a graph per kind with every place in it, to compare them: *Solinstrålning global, Tyresö och Hunnebostrand
     (satellit)*, and the same for *direkt* and *diffus*;
   - each place in its own colour (`dashboard.color`), the same in all three graphs;
   - the global radiation also as a value widget per place.

   With `FIRMS_KEY`, a device *Rymddata Sverige* with *Brandhärdar i Sverige, per dygn (satellit)*, type `fire_count`,
   topic `obj/space/firms/sweden/count`, as a graph.
   They are found again by their topics (and the devices by `space.place`), so it can run any number of times.
2. Fills the history from `START` (or the last `DAYS` days) up to the latest hour the satellites have, each value with
   its own timestamp, a month at a time; the fire hotspots one value per day (at 12:00 UTC), five days at a time.
   IoT Open keeps past timestamps in the log, so the graphs are full at once.
3. After that only sends what IoT Open does not have yet (from the latest value in `/api/v2/status`); the fire
   hotspots then as the count of the last 24 h. A dropped connection to a source is tried again three times, and a run
   that stops half-way is taken up by the next one.

It publishes over MQTT on WebSocket (`wss://<server>/mqtt`, the API key as user and password) as
`{"value": …, "timestamp": …}` on `<client_id>/<topic>`, and uses the REST API for the device, the functions and
the latest values.

## Run it

```
IOT_KEY=<api key> IID=<installation id> SITES="Tyresö:59.244:18.229;Hunnebostrand:58.442:11.304" START=2026-06-19 node rymddata.mjs
```

| Variable | Default | |
|---|---|---|
| `IOT_KEY` | (required) | an IoT Open API key that may create devices and functions and publish in the installation |
| `IID` | (required) | the installation's id |
| `SITES` | | the places, `name:latitude:longitude` separated by `;`; the name names the device and the topics |
| `PLACE`, `LAT`, `LON` | Jönköping, 57.78, 14.16 | one place, when `SITES` is not set |
| `START` | | the first day of the history, `YYYY-MM-DD` (Open-Meteo's satellite archive starts about March 2026) |
| `DAYS` | 7 | days of history when `START` is not set (0-400) |
| `FIRMS_KEY` | | NASA FIRMS `MAP_KEY`: [ask for one](https://firms.modaps.eosdis.nasa.gov/api/map_key/), it comes by e-mail |
| `LYNX` | `https://lynx.iotopen.se` | the IoT Open server |

`--loop` keeps it running and fetches every hour.

### Every hour, with Docker

```
sudo mkdir -p /opt/rymddata && sudo cp rymddata.mjs /opt/rymddata/
sudo cp env.example /opt/rymddata/env && sudo chmod 600 /opt/rymddata/env   # fill it in
sudo docker run --rm --env-file /opt/rymddata/env -v /opt/rymddata:/app node:22-alpine node /app/rymddata.mjs
```

and in root's crontab (`sudo crontab -e`):

```
7 * * * * docker run --rm --env-file /opt/rymddata/env -v /opt/rymddata:/app node:22-alpine node /app/rymddata.mjs >> /var/log/rymddata.log 2>&1
```

Keep the API key in the env file only (`chmod 600`), never in the repository: `env` and `.env` are ignored by git.

## Tested

Against IoT Open, from midsummer (2026-06-19) to 1 December 2026: 3 873 hourly values per place for Tyresö and
Hunnebostrand (11 619 with direct and diffuse), and 166 days of fire hotspots in Sweden (3 032 in all, at most 54 on
16 July). The global radiation per month, in kWh/m²:

| | Jun (from 19th) | Jul | Aug | Sep | Oct | Nov |
|---|---|---|---|---|---|---|
| Tyresö | 73 | 167 | 136 | 77 | 33 | 10 |
| Hunnebostrand | 76 | 190 | 148 | 81 | 40 | 14 |

## Next steps

- **Small lakes:** Landsat 8/9 Collection 2 Level-2 surface temperature, 30 m (100 m thermal), every ~8 days with both
  satellites and a clear sky; free through Microsoft Planetary Computer. Copernicus' lake surface temperature is 1 km,
  which only works for large lakes.
- **Lake water quality:** Copernicus (Sentinel-3/-2), turbidity and trophic state at 100 m, every ~10 days; a free
  Copernicus Data Space account.

## License

MIT
