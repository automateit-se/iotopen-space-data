# Satellite data to IoT Open

Space data as any other sensor in [IoT Open](https://iotopen.se): satellite values become functions in an
installation, next to the ground sensors, with the same history, permissions and dashboards (for example
[IoT Open Dashboard](https://github.com/automateit-se/iotopen-dashboard)).

`rymddata.mjs` is one file for Node.js 22 or later, without dependencies. Function names are in Swedish.

## Sources

| Source | What | Resolution | Key |
|---|---|---|---|
| [Open-Meteo Satellite Radiation API](https://open-meteo.com/en/docs/satellite-radiation-api) | global, direct and diffuse solar radiation (W/m²), hourly, for one or more places; history from about March 2026 | a few km | none |
| [Digital Earth Sweden](https://digitalearth.se/data/) (openEO), Sentinel-3 SLSTR | land surface temperature (°C) around each place, at each clear pass (2-4 a day when clear); since 20 Nov 2026 | 1 km | account |
| [Digital Earth Sweden](https://digitalearth.se/data/) (openEO), Sentinel-2 | NDVI (how green, 0-1) on a field at each place, at each clear pass (every few days when clear); since 2018 | 10 m | account |
| [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/) (VIIRS NOAA-20) | hot spots in a rectangle over Sweden and parts of its neighbours: the count per day (standard processing, then near real time); the most intense one in `msg` | 375 m | free `MAP_KEY` (optional) |

Solar radiation fits the energy case: the satellite's view next to the site's own solar production. The land surface
temperature is the ground's own temperature, not the air's: colder than the air on a clear night, warmer in the sun.
NDVI follows a field through the season: up as the crop grows, down at harvest.

### Digital Earth Sweden

[Digital Earth Sweden](https://digitalearth.se/) (Rymdstyrelsen, RISE, AI Sweden, LTU) keeps Copernicus data over
Sweden ready for analysis in an Open Data Cube. Its STAC catalogue is open (`https://explorer.digitalearth.se/stac`),
the data itself is read through openEO (`https://openeo.digitalearth.se`) with an account: ask at
info@digitalearth.se. openEO runs the process on their side and answers with one mean per area and pass:

- **Land surface temperature** (`des_s3_slstr_l2lst`, Sentinel-3 SLSTR L2): the mean over 5 × 5 km around each place,
  land only, where the product does not flag cloud (`confidence_in` bit 14 for cloud, bit 3 for land). It came close
  to the air temperature in tests (-4.7 °C on the ground against -4.4 °C in the air on a clear evening in Tyresö).
- **NDVI** (`s2_msi_l2a`, Sentinel-2 L2A): (B08 - B04) / (B08 + B04) over 300 × 300 m, masked by the scene
  classification (no data, saturated, cloud shadow, cloud, cirrus). Pick a field: in the example the nearest one that
  is all arable land in Naturvårdsverket's land cover (NMD 2018, also in Digital Earth Sweden).

The data is CC BY 4.0: name *Digital Earth Sweden* and *Copernicus Sentinel* where it is shown. A question takes one to
two minutes on their side, so a run asks only at the hours in `DES_HOURS` (or with `--des`).

### What the hot spots are

A hot spot is a 375 m pixel the satellite sees as much hotter than its surroundings, on a pass by day or by night.
Most of them are not fires: from midsummer to 1 December, 88 % of the 3 032 came from 24 places seen day after day,
also in November - steel works, smelters, cement works and a refinery flare, e.g. Torneå (645), Luleå (544), Brahestad
(349), Oxelösund (309), Rönnskär (183), Slite (138) and Vargön (about 100). A fire gives several pixels, on several
passes. The rectangle (`10.5,55.0,24.5,69.5`) also takes in northern Finland, parts of Norway, Denmark, the Baltic
coast and Kaliningrad. So the count is what the satellite sees as hot, not the number of fires in Sweden.

## What it does

1. Creates, the first time, a device *Rymddata &lt;place&gt;* (type `satellite`) per place, with the functions
   *Solinstrålning global / direkt / diffus &lt;place&gt; (satellit)*: type `solar_radiation`, `W/m²`, topics
   `obj/space/<place>/ghi`, `/direct`, `/diffuse`. They show up on the dashboard at once:
   - a graph per kind with every place in it, to compare them: *Solinstrålning global, Tyresö och Hunnebostrand
     (satellit)*, and the same for *direkt* and *diffus*;
   - each place in its own colour (`dashboard.color`), the same in all three graphs;
   - the global radiation also as a value widget per place.

   With `FIRMS_KEY`, a device *Rymddata Sverige* with *Heta punkter, Sverige med omnejd, per dygn (satellit)*, type
   `hotspot_count`, topic `obj/space/firms/hotspots/day`, as a graph. A function on the earlier topic
   `obj/space/firms/sweden/count` (*Brandhärdar i Sverige*) is moved to the new topic and renamed, keeping its id.
   That needs a key that may change functions; with one that may only create them, the run says so and skips the
   hot spots (the solar radiation still runs) until the function's `topic_read` is changed by hand.
   With `DES_USER`, *Markytans temperatur &lt;place&gt; (satellit)* (type `temperature`, `°C`, topic
   `obj/space/<place>/lst`) per place, in one graph *Markytans temperatur, Tyresö och Hunnebostrand (satellit)*;
   and with `FIELDS`, *Grönska (NDVI) åker vid &lt;place&gt; (satellit)* (type `ndvi`, 0-1, topic
   `obj/space/<place>/ndvi_field`) per field, in one graph. The values are sparse (clear passes only), so dots
   (*Visa som: Punkter*, dashboard 0.27.0) show them better than a line.
   They are found again by their topics (and the devices by `space.place`), so it can run any number of times.
2. Fills the history from `START` (or the last `DAYS` days) up to the latest hour the satellites have, each value with
   its own timestamp, a month at a time; the hot spots one value per whole day (at 12:00 UTC), five days at a time.
   IoT Open keeps past timestamps in the log, so the graphs are full at once.
3. After that only sends what IoT Open does not have yet (from the latest value in `/api/v2/status`); a day's hot
   spots once, 6 h after the day ended (UTC), when the satellite's passes have reached FIRMS. A dropped connection to a source is tried again three times, and a run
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
| `DES_USER`, `DES_PASSWORD` | | a Digital Earth Sweden account: land surface temperature at each place, NDVI on each field |
| `FIELDS` | | the fields for NDVI, `name:latitude:longitude` separated by `;`, the name that of a place in `SITES` |
| `DES_HOURS` | `0,6,12,18` | the UTC hours a run also asks Digital Earth Sweden; `--des` asks now |
| `DES_URL` | `https://openeo.digitalearth.se` | the openEO server |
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
Hunnebostrand (11 619 with direct and diffuse), and 165 days of hot spots (3 032 in all, at most 54 on 16 July, 45 of
them at the steel works and smelters above). The global radiation per month, in kWh/m²:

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
