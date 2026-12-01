# Satellite data to IoT Open

Space data as any other sensor in [IoT Open](https://iotopen.se): satellite values become functions in an
installation, next to the ground sensors, with the same history, permissions and dashboards (for example
[IoT Open Dashboard](https://github.com/automateit-se/iotopen-dashboard)).

`rymddata.mjs` is one file for Node.js 22 or later, without dependencies. Function names are in Swedish.

## Sources

| Source | What | Resolution | Key |
|---|---|---|---|
| [Open-Meteo Satellite Radiation API](https://open-meteo.com/en/docs/satellite-radiation-api) | global, direct and diffuse solar radiation (W/m²), hourly, for a point | a few km | none |
| [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/) (VIIRS NOAA-20, near real time) | fire hotspots in Sweden the last 24 h: the count, the most intense one in `msg` | 375 m | free `MAP_KEY` (optional) |

Solar radiation fits the energy case: the satellite's view next to the site's own solar production. Fire hotspots fit
rescue services and preparedness.

## What it does

1. Creates, the first time, a device *Rymddata &lt;place&gt;* (type `satellite`) with the functions:
   - *Solinstrålning global (satellit)*, *direkt*, *diffus*: type `solar_radiation`, `W/m²`, topics
     `obj/space/<place>/ghi`, `/direct`, `/diffuse`. Global has `dashboard.widget` = `value`, and all three are in the
     graph *Solinstrålning &lt;place&gt; (satellit)* (`dashboard.chart`), so they show up on the dashboard at once.
   - with `FIRMS_KEY`: *Brandhärdar i Sverige, senaste dygnet (satellit)*, type `fire_count`, topic
     `obj/space/firms/sweden/count`.
   They are found again by their topics (and the device by `space.place`), so it can run any number of times.
2. Fills the history: the last `DAYS` days (default 7), and today up to the latest hour the satellites have, each
   value with its own timestamp. IoT Open keeps past timestamps in the log, so the graph is full at once.
3. After that only sends hours that IoT Open does not have yet (from the latest value in `/api/v2/status`).

It publishes over MQTT on WebSocket (`wss://<server>/mqtt`, the API key as user and password) as
`{"value": …, "timestamp": …}` on `<client_id>/<topic>`, and uses the REST API for the device, the functions and
the latest values.

## Run it

```
IOT_KEY=<api key> IID=<installation id> PLACE=Jönköping LAT=57.78 LON=14.16 node rymddata.mjs
```

| Variable | Default | |
|---|---|---|
| `IOT_KEY` | (required) | an IoT Open API key that may create devices and functions and publish in the installation |
| `IID` | (required) | the installation's id |
| `PLACE`, `LAT`, `LON` | Jönköping, 57.78, 14.16 | the point for the solar radiation; `PLACE` names the device and the topics |
| `DAYS` | 7 | days of history the first time (0-30) |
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

## Next steps

- **Small lakes:** Landsat 8/9 Collection 2 Level-2 surface temperature, 30 m (100 m thermal), every ~8 days with both
  satellites and a clear sky; free through Microsoft Planetary Computer. Copernicus' lake surface temperature is 1 km,
  which only works for large lakes.
- **Lake water quality:** Copernicus (Sentinel-3/-2), turbidity and trophic state at 100 m, every ~10 days; a free
  Copernicus Data Space account.

## License

MIT
