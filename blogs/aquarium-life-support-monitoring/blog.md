# Building an Aquarium Life-Support Monitoring System with GridDB Native and Node.js

![Reef, planted, and quarantine tanks in a dim equipment room, connected by data lines to a database and a dashboard showing the quarantine tank in red](assets/cover.jpg)

This tutorial builds a life-support monitor for a room of aquarium tanks: a live dashboard that tracks each tank's temperature, pH, dissolved oxygen, ammonia, and pump flow, raises an alert the moment a value leaves its safe range, and lets an operator react by resetting equipment or logging maintenance. It uses a React dashboard and a Node.js server, and stores readings, alerts, equipment state, and maintenance in GridDB Cloud through GridDB's native client.

## Table of Contents

- [Background](#background)
- [What You'll Build](#what-youll-build)
- [Why Use GridDB Native?](#why-use-griddb-native)
- [System Architecture](#system-architecture)
- [Requirements](#requirements)
- [How to Run](#how-to-run)
- [Data Model](#data-model)
- [Bridge Internals and API Surface](#bridge-internals-and-api-surface)
- [Monitoring the Tanks](#monitoring-the-tanks)
- [Alert, Equipment, and Maintenance Lifecycles](#alert-equipment-and-maintenance-lifecycles)
- [Life-Support Simulation](#life-support-simulation)
- [Query Patterns and Examples](#query-patterns-and-examples)
- [Production Integration](#production-integration)
- [Future Work](#future-work)
- [Conclusion](#conclusion)
- [Related Documentation](#related-documentation)

## Background

Many of the problems that kill fish in a tank start as slow failures that nobody noticed in time. A circulation pump clogs, and ammonia builds up over a few hours until the fish are gasping. A heater trips overnight, and a reef tank drifts down toward room temperature by morning. An air pump stops, and dissolved oxygen sinks a little with every hour.

A keeper running a room of tanks, at a public aquarium, a fish store, or a research lab, usually checks water with test kits once or twice a day. That catches problems, but often hours too late. Sensors can catch them in minutes, but only if someone is watching the numbers, and the numbers mean different things in different tanks: 26 °C is fine for freshwater but close to the top of the range for a reef, and an ammonia level a freshwater tank shrugs off is already dangerous for corals.

This app watches the numbers for the keeper. Every tank has a profile with its safe ranges. Each reading is checked against that profile, and the moment a value leaves its range, an alert opens. When the keeper fixes the cause, by resetting a pump or doing a water change, the next good reading closes the alert by itself.

## What You'll Build

- A tank grid of 12 tanks in three zones, Reef, Freshwater, and Quarantine. Each tile shows four key readings coloured against that tank's safe range, plus a status dot for its pump, heater, and air pump.
- A tank panel with a one-hour chart for each of the five metrics, drawn over the tank's safe band; the active alerts with an **Ack** button; switches for each piece of equipment, with **Reset** for one in fault; and buttons to log a water change, a buffer dose, a filter clean, or a feeding.
- A 3D view of the same room, one click away, where the water, fish, bubbles, and lamps show each tank's state.
- An event feed of alerts opened, cleared, and acknowledged, equipment changes, and maintenance. It starts collapsed to the newest event; click its header to open the full list.
- A summary row: tanks reporting, tanks in alert, active and unacknowledged alerts, equipment faults, and equipment switched off.
- A simulator in which the equipment really matters: switch off a heater and the tank cools, a failed pump stops the flow and lets ammonia climb, and a water change brings ammonia back down.
- Two ways to run it: a demo with no database, or live on GridDB Cloud.

## Why Use GridDB Native?

GridDB Cloud also offers a Web API over HTTPS, but some environments don't allow database operations through an HTTP API. Since GridDB Cloud v3.2, the native Java and Python clients can connect over the public internet with `connectionRoute=PUBLIC`, so you no longer need a VPN or VNet peering to use them from your own machine.

Life-support data splits neatly into GridDB's two container types, and the native client exposes both directly:

- **Collections for state that changes.** Equipment switches between on, off, and fault; an alert opens, gets acknowledged, and closes. Each is a row with a stable ID that `get(key)` fetches and `put(row)` replaces.
- **TimeSeries for readings that only pile up.** Each tank gets its own TimeSeries container. Its history stays separate from every other tank's, so the last hour of one tank is one time-window query on a small container.
- **A whole reading in one row.** Temperature, pH, oxygen, ammonia, and flow share one row per timestamp, so a single `put` stores everything a tank's probes measured at that moment.
- **The timestamp is the key.** A sensor that resends a reading after a network glitch writes the same row again, which leaves one row. The alert ID is built from the reading time too, so a resent reading can't open a second alert.

The current GridDB Python client is built on the GridDB Java client through JPype, so this app uses it from a small Python worker. Node.js serves the dashboard and the HTTP API and hands every database call to that worker.

## System Architecture

Here is how the pieces work together while the tanks run:

1. **A tank reports.** The tank's controller (or, in this tutorial, the simulator) sends a reading of all five metrics to the Node.js API server, which checks the values and hands them to the Python worker.
2. **The worker stores it and checks it.** It saves the reading in the tank's own TimeSeries container, then compares it with the tank's profile. A metric that just left its range opens an alert; a metric that just came back closes one. Both go into the event feed.
3. **The board stays live.** Every 5 seconds the dashboard asks for the facility state and the events, so the tiles, colours, and totals stay current.
4. **The keeper reacts.** From the tank panel, they acknowledge an alert, reset a faulted pump, or log a water change. Each action is a row in GridDB and an entry in the feed.
5. **The next reading settles it.** Once the cause is fixed, the next reading back inside the range closes the alert. Nobody has to close it by hand.

Two extras help when you are trying it out: the simulator sends a reading for every tank every 5 seconds and occasionally breaks a piece of equipment, and demo mode swaps GridDB Cloud for an in-memory store so you can run the app without a database.

![Aquarium Monitor architecture](assets/architecture.png)

*Figure 1. Aquarium Monitor architecture: React dashboard, Node.js API, Python worker, and GridDB Cloud.*

Under the hood, the dashboard talks to Node.js over plain HTTP and JSON. Node.js never talks to GridDB directly: it writes each operation as one line of JSON (NDJSON) to the Python worker's stdin, tagged with a request ID, and matches the reply that comes back on stdout. The worker uses the GridDB Python client, which calls the GridDB Java client through JPype, so every read and write travels over GridDB's native connection rather than the Web API. The only HTTPS step is discovery: the client looks up the cluster through the Notification Provider URL.

The worker starts once, together with the server, and stays running. It keeps the JVM and the GridDB store open between requests and handles one operation at a time. That matters for alerts: because readings are evaluated one after another, two readings for the same tank can never both decide to open the same alert.

![Native connection sequence from Node.js through the Python worker, JPype and the Java client to GridDB Cloud](assets/native-connection-sequence.png)

*Figure 2. One native request, step by step: Node.js starts a persistent Python worker once, then sends each operation as an NDJSON line. The worker calls GridDB through JPype and the Java client over a native TLS/TCP connection, and replies with `{id, ok, result}`.*

See the official [GridDB Python client](https://github.com/griddb/python_client) and [Cloud public native connection article](https://www.griddb.net/en/blog/connecting-to-griddb-cloud-v3-2-from-your-local-dev-environment-no-vpn-no-vnet-peering/) for the client architecture and route configuration.

## Requirements

### Node.js

Install [Node.js](https://nodejs.org/en/download) 22 or newer. The API server uses built-in Node modules for the HTTP server and process bridge. The dashboard is a React application built with Vite, Tailwind CSS, and shadcn-style components; the workspace commands build it before starting the API, which serves the static output from `dashboard/dist`.

### Python

[Python](https://www.python.org/downloads/) 3.12 is recommended. The macOS setup script installs the GridDB Python package, JPype, and PyArrow into the project virtual environment at `apps/native-bridge/.venv/`.

### Java and Maven

The GridDB Python client invokes the Java API through JPype. The included macOS setup script uses Homebrew to install OpenJDK 21 and Maven, then builds the Arrow adapter. On other systems, install a Java 21 JDK such as [Eclipse Temurin](https://adoptium.net/temurin/releases/?version=21) and [Apache Maven](https://maven.apache.org/download.cgi) yourself.

### GridDB Cloud

Use a GridDB Cloud service with a supported public native route. From the portal:

1. Generate the Notification Provider URL.
2. Add your application's public outbound IP to the GridDB access list.
3. Download the compatible Cloud Java library bundle and extract `gridstore-advanced.jar` into `apps/native-bridge/lib/`.

The setup script supplies the public libraries; it does not download the licensed Cloud JAR. Keep the JAR and real credentials outside a public repository.

![GridDB Cloud Notification Provider URL location](assets/notification-provider-url.png)

*Figure 3. The cluster overview shows the Notification Provider URL for external connections.*

![GridDB Cloud native network access settings](assets/network-access.png)

*Figure 4. Allow your application's public outbound IP under GridDB Access.*

![GridDB Cloud library and plugin download location](assets/griddb-cloud-lib-plugin.png)

*Figure 5. Where to download the GridDB Cloud Java library.*

## How to Run

This part is optional: follow it if you want to try the app yourself. Steps 1 to 6 run it against your own GridDB Cloud. If you only want to look around, clone the repository and jump to the demo at the end of step 6.

### 1. Clone the repository

```bash
git clone https://github.com/junwatu/aquarium-life-support-monitoring.git
cd aquarium-life-support-monitoring/apps
npm install
```

The app lives in `apps/`, and every command below runs from there.

### 2. Install the native dependencies

On macOS:

```bash
npm run setup:mac
```

The setup script needs [Homebrew](https://brew.sh). It installs Java and Maven, creates the Python virtual environment, builds the GridDB Python client, and prepares the public runtime JARs. On Linux and Windows, install these manually by following the official client instructions.

### 3. Install the GridDB Cloud JAR

Extract `gridstore-advanced.jar` from the Cloud Java library bundle you downloaded, and copy it to:

```text
native-bridge/lib/gridstore-advanced.jar
```

Or pass the Cloud Java library RPM from the bundle to the installer, which extracts the JAR for you:

```bash
npm run install:cloud-jar -- "/path/to/griddb-ee-java-lib-5.9.0-linux.x86_64.rpm"
```

The runtime directory should now contain these four files:

```text
gridstore.jar
gridstore-arrow.jar
arrow-memory-netty.jar
gridstore-advanced.jar
```

This project loads the Java client, so pick the Cloud Java library bundle, not the Web API or C client package.

### 4. Configure environment variables

Copy the example environment file:

```bash
cp native-bridge/.env.example native-bridge/.env
```

Fill in your own values:

```dotenv
GRIDDB_NOTIFICATION_PROVIDER='https://your-provider-url'
GRIDDB_CLUSTER_NAME='your-cluster'
GRIDDB_DATABASE='your-database'
GRIDDB_USERNAME='your-user'
GRIDDB_PASSWORD='your-password'
GRIDDB_CONNECTION_ROUTE='PUBLIC'
GRIDDB_SSL_MODE='PREFERRED'
GRIDDB_REQUEST_TIMEOUT_MS='30000'
AQUARIUM_CONTAINER_PREFIX='aquarium_demo'
AQUARIUM_API_HOST='127.0.0.1'
AQUARIUM_API_PORT='3005'
```

The workspace commands load `native-bridge/.env` automatically, and shell environment variables take precedence. Keep the provider URL quoted, do not commit `.env`, and use a dedicated database or container prefix. The prefix must start with a letter and contain at most 41 letters, digits, or underscores.

Now check the local setup:

```bash
npm run doctor
```

`doctor` checks the configuration and local dependencies only. A passing check does not mean GridDB Cloud is reachable yet.

### 5. Initialize the GridDB containers

```bash
npm run init
```

This creates 19 containers: six Collections, one facility TimeSeries, and one `telemetry_` TimeSeries per tank (12 in all). Running it again reports existing compatible containers as `unchanged`, and an incompatible existing schema stops initialization without deleting any data.

Example output, abbreviated:

```text
[
  {
    "name": "aquarium_demo_tanks",
    "status": "created"
  },
  {
    "name": "aquarium_demo_profiles",
    "status": "created"
  },
  {
    "name": "aquarium_demo_equipment",
    "status": "created"
  },
  ...
  {
    "name": "aquarium_demo_telemetry_R01",
    "status": "created"
  },
  ...
]
```

If `init` times out, your outbound IP is usually missing from the GridDB Cloud access list. Add it in the portal and retry.

### 6. Seed the tanks and start the app

Seed the profiles, tanks, and equipment. This adds anything missing (new devices start switched on), keeps existing rows, and writes a first reading for any tank that has none, right in the middle of its safe range.

```bash
npm run seed
```

Check the GridDB connection:

```bash
npm run dev:griddb
```

Start the live server. It checks the connection and the seeded tanks before it starts listening:

```bash
npm run dev:live
```

Then open this URL in your browser:

```text
http://127.0.0.1:3005
```

The header shows `GridDB Cloud`. Every tank starts healthy and every device is on, so the board is all green. Start the simulator from the header to get readings flowing; it is stopped by default. To cause trouble on purpose, open a tank and switch its heater off, and watch the temperature fall toward room temperature over the next minute.

You can also run the demo version, which needs only step 1:

```bash
npm run dev:demo
```

The header says `Demo · memory only`. The demo starts with one incident already under way: the circulation pump in quarantine tank Q02 has failed, the flow is 0, ammonia is at 0.14 ppm, and two alerts are open. It keeps everything in memory and resets when the server stops. Stop the live server first, because both use port 3005.

![Aquarium Monitor dashboard in demo mode, with the tank grid, the collapsed event feed, and tank Q02's panel open](assets/dashboard-demo.png)

*Figure 6. The dashboard in demo mode with the simulator running. Q02's circulation pump is in fault, so flow is 0 and ammonia keeps climbing above its safe band; the panel on the right shows both open alerts, the **Reset** button for the pump, and the maintenance buttons. Q01 is in alert too: the simulator has failed its air pump, so its oxygen is falling.*

## Data Model

All container names begin with `AQUARIUM_CONTAINER_PREFIX` (default `aquarium_demo`).

![Aquarium Monitor data model](assets/data-model.png)

*Figure 7. Aquarium Monitor data model: setup, operations, and time series. References between containers are kept by the app; GridDB does not enforce them.*

The containers fall into three groups:

**Setup**

- `tanks`: the 12 tanks, four each in the Reef, Freshwater, and Quarantine zones. Each tank points to a profile. A disabled tank's readings are refused.
- `profiles`: the safe ranges for each kind of tank. Temperature and pH have a low and a high limit; oxygen and flow only a minimum; ammonia only a maximum.
- `equipment`: three devices per tank, 36 in all: a circulation pump, a heater, and an air pump, each `on`, `off`, or `fault`.

| Profile | Temperature (°C) | pH | O₂ min (mg/L) | NH₃ max (ppm) | Flow min (L/h) |
| --- | --- | --- | --- | --- | --- |
| Reef | 24–27 | 7.9–8.4 | 6.0 | 0.05 | 600 |
| Freshwater | 22–28 | 6.5–7.8 | 6.0 | 0.25 | 400 |
| Quarantine | 24–28 | 6.8–8.2 | 6.5 | 0.10 | 300 |

**Operations**

- `alerts`: one row per episode of one metric out of range in one tank. It records the value and the limit it crossed, when it opened and closed, whether it is still active, and whether someone acknowledged it.
- `maintenance`: one row per job: water change, buffer dose, filter clean, or feeding, with an optional note.
- `events`: the activity feed, read by `/api/events`. Each event's ID comes from whatever caused it, so the same cause can never show up twice in the feed.

**Time series**

- `telemetry_<tankId>`: one container per tank, with temperature, pH, dissolved oxygen, ammonia, and pump flow at each reading. `/api/tanks/:id/telemetry` reads it for the charts.
- `facility`: active alerts, tanks in alert, and equipment faults. A sample is written on every simulator tick and every manual equipment change, and `/api/history` reads it back.

[Full column reference](https://github.com/junwatu/aquarium-life-support-monitoring/blob/main/docs/data-model.md): every column, its type, and what it holds.

## Bridge Internals and API Surface

### Node.js API routes

The browser talks to `src/server.js`, which uses Node's built-in `node:http` module and serves the dashboard files too.

| Method | Route | Function |
| --- | --- | --- |
| GET | `/api/health` | Real native database check; demo reports no database |
| GET | `/api/facility` | Tanks with latest reading, equipment, active alerts, last maintenance; profiles; totals; simulator status |
| GET | `/api/events` | Newest 100 events |
| GET | `/api/history?hours=24` | Up to 1,000 facility samples, 1–168h window |
| GET | `/api/tanks/:id/telemetry?hours=1` | One tank's readings with min, average, and max per metric, 1–168h window |
| POST | `/api/telemetry` | Store a reading: `{tankId, temperature, ph, oxygen, ammonia, flow, timestamp?}` |
| POST | `/api/alerts/ack` | Acknowledge an alert: `{alertId}` |
| POST | `/api/equipment` | Switch a device: `{commandId, equipmentId, state}`, state `on` or `off` |
| POST | `/api/maintenance` | Log a job: `{logId, tankId, kind, note?}` |
| POST | `/api/simulator/start` | Start the simulator timer; send `{}` |
| POST | `/api/simulator/stop` | Stop the simulator timer; send `{}` |

POST routes require `Content-Type: application/json`. A reading always returns 201, and an acknowledgement always returns 200 (acknowledging twice reports `replayed: true`). An equipment command or maintenance entry returns 201 the first time and 200 for a matching retry. Invalid input returns 400 (including a sensor value outside what the probe can measure, such as a pH of 15, and tank or equipment IDs that don't exist), an unknown alert returns 404, a reused ID with a different payload returns 409, and native failures return 503.

### How the server handles a request

A request passes through three layers in `src/`: `server.js` routes it, `aquarium-service.js` checks the input, and `griddb-client.js` sends it to the Python worker. The snippets below are trimmed from those files.

**1. Route the request.** The server is plain `node:http`. Each route calls one service method, and the error name sent back by the worker becomes the HTTP status:

```js
const statuses = { ValueError: 400, ConflictError: 409, LookupError: 404 };

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    let result;
    let status = 200;
    if (req.method === 'GET' && url.pathname === '/api/facility') result = await service.snapshot();
    else if (req.method === 'POST' && url.pathname === '/api/telemetry') {
      result = await service.telemetry(await body(req));
      status = 201;
    } else if (req.method === 'POST' && url.pathname === '/api/equipment') {
      result = await service.setEquipment(await body(req));
      status = result.replayed ? 200 : 201;
    }
    // ...the other routes
    else { json(res, 404, { error: 'Endpoint not found' }); return; }
    json(res, status, result);
  } catch (error) {
    json(res, error.status || statuses[error.name] || 503, { error: error.message });
  }
});
```

**2. Check the input.** `AquariumService` rejects bad input before anything reaches GridDB. Every metric must be a number inside what a probe can physically report, which keeps a broken sensor from writing nonsense, and a timestamp must carry a time zone because it becomes the row key:

```js
export const SENSOR_RANGES = { temperature: [0, 40], ph: [0, 14], oxygen: [0, 20], ammonia: [0, 10], flow: [0, 10000] };

export function telemetryPayload(body) {
  if (typeof body.tankId !== 'string' || !TANK_RE.test(body.tankId)) invalid('Invalid tank');
  const out = { tankId: body.tankId };
  for (const [metric, [low, high]] of Object.entries(SENSOR_RANGES)) {
    const value = body[metric];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) invalid(`${metric} must be a number from ${low} to ${high}`);
    out[metric] = value;
  }
  // Sensors send their own timestamp: it is the row key, so a resent reading overwrites itself.
  if (body.timestamp !== undefined) {
    if (!/(Z|[+-]\d{2}:\d{2})$/.test(body.timestamp)) invalid('timestamp must be an ISO 8601 date-time with a time zone');
    out.timestamp = body.timestamp;
  }
  return out;
}
```

These sensor ranges are not the safe ranges. A pH of 7.5 in a reef tank is a perfectly valid reading that the worker will store and then raise an alert about; a pH of 15 is not a reading at all, so it is rejected with 400.

**3. Send it to the worker.** `GridDBClient.request` writes one JSON line to the worker's stdin with a numbered `id` and keeps the promise in a pending map. When the worker prints its reply line, the client finds the promise by `id` and settles it. If no reply arrives in time (30 seconds by default), the client stops the worker, because the write may or may not have happened:

```js
request(operation, payload = {}) {
  const id = this.#nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      this.#failAll(new Error(`GridDB operation ${operation} timed out; the write outcome may be unknown.`));
      this.#child.kill('SIGKILL');
    }, this.#timeoutMs);
    this.#pending.set(id, { resolve, reject, timer });
    this.#child.stdin.write(`${JSON.stringify({ ...payload, id, operation })}\n`);
  });
}
```

Here is what crosses the pipe when the keeper resets the failed pump in tank Q02. Node.js writes one line:

```json
{"commandId":"5b5207cb-92ab-491e-b410-132535258ba1","equipmentId":"Q02-PUMP","state":"on","id":12,"operation":"set_equipment"}
```

The worker switches the pump on and prints one line back with the same `id`:

```json
{"id":12,"ok":true,"result":{"equipment":{"id":"Q02-PUMP","tankId":"Q02","kind":"PUMP","state":"on","updatedAt":"2026-12-21T00:16:50.730Z"},"changed":true,"replayed":false,"warnings":[]}}
```

If the same `commandId` comes back asking for something different, the reply carries the error instead, and the server turns `ConflictError` into a 409:

```json
{"id":13,"ok":false,"error":{"type":"ConflictError","message":"commandId was already used for a different command"}}
```

In demo mode the server gets a `DemoStore` instead of a `GridDBClient`. It has the same `request(operation, payload)` method, so the routes and the service don't change.

### Connecting to GridDB Cloud

When the worker starts, it loads the GridDB Java client into a JVM and opens the store. This is trimmed from `start_gridstore()` in `python/griddb_worker.py`:

```python
import os
from pathlib import Path
import jpype

lib = Path(__file__).resolve().parents[1] / "lib"
if not jpype.isJVMStarted():
    jpype.startJVM(classpath=[str(path) for path in sorted(lib.glob("*.jar"))])

import griddb_python as griddb  # import after the JVM is running

store = griddb.StoreFactory.get_instance().get_store(
    notification_provider=os.environ["GRIDDB_NOTIFICATION_PROVIDER"],
    cluster_name=os.environ["GRIDDB_CLUSTER_NAME"],
    database=os.environ["GRIDDB_DATABASE"],
    username=os.environ["GRIDDB_USERNAME"],
    password=os.environ["GRIDDB_PASSWORD"],
    ssl_mode=os.environ.get("GRIDDB_SSL_MODE", "PREFERRED"),
    connection_route="PUBLIC",
)
```

A few details matter here:

- **The four JARs.** `lib/` holds `gridstore.jar`, `gridstore-arrow.jar`, `arrow-memory-netty.jar`, and `gridstore-advanced.jar`. The last one comes from the GridDB Cloud download (step 3 of How to Run) and is needed for the Cloud's SSL connection. The worker refuses to start if any of them is missing.
- **`PUBLIC` must be uppercase.** It tells the client to use the public route. The app reads it from `GRIDDB_CONNECTION_ROUTE`; for private access over Azure VNet peering you leave it empty.
- **The connection is lazy.** `get_store` doesn't contact the cluster. The first container call does, which is why `npm run dev:griddb` makes one real request to prove the connection works.

The worker keeps this `store` for its whole life and closes it on shutdown.

### CRUD with the native client

All database work happens in the Python worker. The snippets below are trimmed from `python/init_schema.py` and `python/aquarium.py`.

**Create the containers.** `npm run init` defines each container once. A Collection uses its first column as the row key; a TimeSeries uses its timestamp. The 12 telemetry containers share one five-metric schema:

```python
import griddb_python as griddb

ALERTS = (("alert_id", "STRING"), ("tank_id", "STRING"), ("metric", "STRING"),
          ("value", "DOUBLE"), ("threshold", "DOUBLE"),
          ("opened_at", "TIMESTAMP"), ("closed_at", "TIMESTAMP"),
          ("active", "BOOL"), ("acknowledged", "BOOL"))
TELEMETRY = (("timestamp", "TIMESTAMP"), ("temperature", "DOUBLE"), ("ph", "DOUBLE"),
             ("oxygen", "DOUBLE"), ("ammonia", "DOUBLE"), ("flow", "DOUBLE"))

def create(name, columns, kind):
    info = griddb.ContainerInfo(name, [[c, getattr(griddb.Type, t)] for c, t in columns],
                                type=kind, row_key=True)
    store.put_container(info, modifiable=False).close()

create("aquarium_demo_alerts", ALERTS, griddb.ContainerType.COLLECTION)
for tank_id in ["R01", "R02", "R03", "R04", "F01", "F02", "F03", "F04", "Q01", "Q02", "Q03", "Q04"]:
    create(f"aquarium_demo_telemetry_{tank_id}", TELEMETRY, griddb.ContainerType.TIME_SERIES)
```

**Create a row.** `put` writes a row as a list, in column order. One reading of all five metrics is one row:

```python
import datetime as dt

reading_time = dt.datetime.now(dt.timezone.utc)  # the app uses the sensor's own timestamp

readings = store.get_container("aquarium_demo_telemetry_Q02")
readings.put([reading_time, 26.0, 7.5, 7.4, 0.06, 1010.0])
readings.close()
```

**Read rows.** `get` fetches one row by key. `query` runs TQL and returns a row set. Finding the open alerts of one tank is a query on the `alerts` Collection:

```python
alerts = store.get_container("aquarium_demo_alerts")
alert = alerts.get("Q02_ammonia_1797812195342")  # None if the key doesn't exist

rs = alerts.query("SELECT * WHERE active AND tank_id = 'Q02' LIMIT 1001").fetch()
while rs.has_next():
    row = rs.next()
rs.close()
alerts.close()
```

**Update a row.** `put` on an existing key replaces the row, so an update is read, change, put. Closing an alert sets its close time and clears `active` on the same row:

```python
alerts = store.get_container("aquarium_demo_alerts")
row = alerts.get("Q02_ammonia_1797812195342")  # use the ID of an open alert
row[6] = reading_time   # closed_at
row[7] = False          # active
alerts.put(row)
alerts.close()
```

**Delete.** The app never deletes rows. Alerts are closed, not removed, so the history of every incident stays queryable. If you do need a hard delete, the client has `con.remove(key)`.

In the app these calls sit behind three small helpers in `python/aquarium.py`: `put`, `get`, and `read` (a TQL query). They differ from the snippets in one way: they open each container once and keep it open, because every open is an extra round trip to the Cloud. If a call fails, the helper drops that container and the next call opens it again. It never retries by itself, because a failed write may still have been saved.

### What happens if a request is sent twice?

Say a tank controller sends a reading, GridDB stores it, but the reply never makes it back because the Wi-Fi dropped. The controller doesn't know whether the reading was saved, so it sends it again. If that opened a second ammonia alert, the keeper would see the same problem twice; if a resent equipment command toggled the pump again, it might switch it back off.

Each kind of write guards against this in its own way:

- **Readings are keyed by their own timestamp.** The controller sends the time it took the reading, and that time is the TimeSeries row key. Sending the same reading twice writes the same row twice, which leaves exactly one row.
- **Alerts are keyed by what opened them.** An alert's ID is `<tank>_<metric>_<reading time in ms>`, and a metric that already has an open alert never opens another one. A resent reading finds its alert already open and adds nothing.
- **Equipment commands carry an ID picked by the caller.** `commandId` is a UUID the caller creates, and it is also the ID of the event the command writes to the feed. That event doubles as the record of the command: before switching anything, the worker looks the `commandId` up in `events`.
  - **New ID:** the device is switched and the event saved (201).
  - **Same ID, same device and state:** nothing is switched again, and the current device row comes back with `replayed: true` (200).
  - **Same ID, different device or state:** the request is rejected (409).
- **Maintenance uses the same pattern with `logId`,** which is the row key of the maintenance log itself.
- **Events are not repaired by a retry.** A repeated request returns the saved row without writing its event again. If an event failed to save the first time, the response carries a warning and the feed stays without it; the reading, alert, or log entry itself is safe.
- **Acknowledging is naturally repeatable.** Acknowledging an alert that is already acknowledged changes nothing and reports `replayed: true`.

The dashboard keeps the `commandId` or `logId` when a request times out, so pressing the button again retries the same command rather than sending a new one.

## Monitoring the Tanks

There is no separate monitoring service. Everything the board shows is worked out from GridDB every time the dashboard asks for it. Three pieces of code do the work.

**1. The worker builds the facility view.** `snapshot()` in `python/aquarium.py` reads the setup containers, all open alerts, recent maintenance, and the latest reading of each tank, then checks each reading against its tank's profile:

```python
def snapshot(self):
    tanks = self.read("tanks", "SELECT * ORDER BY tank_id ASC LIMIT 65")
    profiles = {row[0]: row for row in self.read("profiles", "SELECT * LIMIT 65")}
    # equipment and open alerts, grouped by tank
    for row in self.active_alerts():  # SELECT * WHERE active LIMIT 1001
        alerts.setdefault(row[1], []).append(alert_json(row))
    for tid, zone, name, profile_id, enabled in tanks:
        reading = reading_json(self.latest_reading(tid))
        out = sorted(breaches(reading, limits(profiles[profile_id]))) if reading else []
        status = ("offline" if not reading or reading["timestamp"] < stale
                  else "alert" if alerts.get(tid) or out else "ok")
        # ...build the tank: reading, breaches, status, equipment, alerts, last maintenance
```

`limits()` turns a profile row into a low and high bound per metric, with `None` where a metric has no bound on that side, and `breaches()` lists every metric outside its bounds. A tank counts as offline if its latest reading is more than 10 minutes old.

**2. The dashboard polls every 5 seconds.** `App.jsx` fetches the facility and the events together, then refreshes the charts for the selected tank:

```js
const POLL_MS = 5000;

const refresh = async () => {
  const [f, ev] = await Promise.all([api('/api/facility'), api('/api/events')]);
  setFacility(f);
  setEvents(ev);
  const selected = selectedRef.current ?? f.tanks.find(t => t.status === 'alert')?.id ?? f.tanks[0]?.id;
  setTelemetry(await api(`/api/tanks/${selected}/telemetry?hours=1`));
};
```

On first load it selects the first tank in alert, so a problem is the first thing you see.

**3. Each value colours itself.** `lib/aquarium.js` uses the same bounds as the server. Outside the range is red; inside, but within 10% of a limit, is amber, an early warning before an alert; anything else is green:

```js
export function metricTone(profile, metric, value) {
  const [low, high] = range(profile, metric);
  if ((low !== null && value < low) || (high !== null && value > high)) return 'late';
  const margin = low !== null && high !== null ? (high - low) * 0.1 : Math.abs(low ?? high) * 0.1;
  if ((low !== null && value < low + margin) || (high !== null && value > high - margin)) return 'warn';
  return 'ok';
}
```

For a reef tank, whose range is 24–27 °C, the margin is 0.3 °C: 26.8 °C turns amber and 27.1 °C turns red. The tank panel's charts shade the safe band behind each line, so you can see how close a value has been running to its limit over the last hour.

### The 3D tank room

A grid is quick to scan, but it doesn't look like the room the keeper walks through. The **Grid / 3D** switch in the header swaps the tiles for a 3D room built with [three.js](https://threejs.org/), with one row of tanks per zone.

![Aquarium Monitor 3D view in dark mode, with quarantine tank Q02 selected, tinted red under an alert beacon, and its panel open on the right](assets/dashboard-3d.png)

*Figure 8. The 3D tank room with Q02 selected. Its water is tinted red, a beacon floats above it, and the first lamp on its stand is red because the circulation pump is in fault. Q01, at the left edge, is also in alert: its air pump has failed.*

Almost everything that moves or changes colour comes from the data:

| In the room | What it shows |
| --- | --- |
| Water colour | The zone's own colour when stable, tinted amber near a limit, red in alert, and grey when offline; murkier as ammonia rises |
| Beacon and red glow | The tank has an open alert; both pulse more slowly once every alert is acknowledged |
| Fish | They slow down when the circulation pump stops, and crowd the surface when oxygen is low |
| Bubbles | Visible only while the air pump is on |
| Heater | Glows while it is on |
| Three lamps on the stand | Pump, heater, and air pump: green for on, dark for off, blinking red for a fault |

Click a tank, or its button in the strip along the bottom, and the camera flies to it and its panel opens. Drag to orbit, scroll to zoom, and press **Overview** to pull back out to the whole room.

The view needs no new API route and no extra GridDB query. It gets the same `tanks` and `profiles` as the grid, from the same 5-second poll. The scene is built once, and each poll only updates it. This is trimmed from `TankRoom3D.jsx`:

```js
function updateTank(record, tank, profile) {
  const tone = tankTone(tank, profile);  // ok, warn, late or muted, from metricTone()
  const equip = Object.fromEntries(tank.equipment.map(e => [e.kind, e.state]));

  const color = record.baseWater.clone();
  if (TONE_TINT[tone]) color.lerp(TONE_TINT[tone], tone === 'late' ? 0.45 : tone === 'warn' ? 0.3 : 0.6);
  record.waterMat.color.copy(color);

  record.bubbles.visible = equip.AIR === 'on';
  record.beacon.visible = tank.alerts.length > 0;
  record.state = { tone, equip, lowOxygen: tank.breaches.includes('oxygen') /* ... */ };
}
```

A separate render loop reads `record.state` on every frame to move the fish, the bubbles, and the blinking lamps, so the room keeps moving smoothly between polls.

three.js is a large library, so the dashboard downloads it only when someone opens the 3D view:

```js
const TankRoom3D = lazy(() => import('@/components/aquarium/TankRoom3D'));
```

The 3D view needs WebGL. If the browser has it turned off, the view says so and the grid still works. The choice of view is remembered in the browser.

## Alert, Equipment, and Maintenance Lifecycles

![How the Aquarium Monitor works](assets/how-it-works.png)

*Figure 9. How the Aquarium Monitor works: one incident from an out-of-range reading to the alert clearing, and the GridDB containers each step writes to.*

Here is the incident the demo starts with, followed from start to finish in quarantine tank Q02.

1. **The pump fails.** Q02's circulation pump goes into `fault`. Without circulation the filter stops working: flow drops to 0 L/h and ammonia starts climbing. The equipment change goes into the feed as an `equipment` event, and the pump's dot on the tile pulses red.
2. **Two alerts open.** The next reading has a flow of 0, below the 300 L/h minimum, and ammonia at 0.14 ppm, above the 0.1 ppm maximum. The worker writes two rows to `alerts`, `Q02_flow_<ms>` and `Q02_ammonia_<ms>`, each with the value and the limit it crossed, and adds an `alert_open` event for each. The tile turns red, and the summary row shows 1 tank in alert, 2 active alerts, 2 unacknowledged, and 1 equipment fault.
3. **The keeper acknowledges.** Pressing **Ack** sets `acknowledged` on the alert row and adds an `alert_ack` event. Unacknowledged drops to 1, but the alert stays open: acknowledging means "I'm on it", not "it's fixed".
4. **The keeper resets the pump.** **Reset** sends `{state: "on"}` with a new `commandId`. The equipment row goes back to `on` and the fault count drops to 0. The alerts are still open, because they belong to the water, not to the pump.
5. **The next reading closes the flow alert.** Flow is back at about 1,000 L/h, so the worker sets `closed_at` and clears `active` on the flow alert, and adds an `alert_close` event. Ammonia is still above 0.1 ppm, so that alert stays open.
6. **A water change finishes the job.** The keeper logs a water change. In the simulator that cuts ammonia by 60%, and the running pump keeps lowering it, so within a reading or two ammonia drops under 0.1 ppm and the last alert closes. The tile turns green.

After the incident, `alerts` still holds both rows, now inactive, with the time they opened and closed: a record of how long the tank was out of range. The feed holds the whole story in order: fault, two alerts, ack, pump on, water change, two clears.

A few things worth knowing:

- **Readings are the source of truth.** The reading is written first. Alerts, events, and facility samples are written after it, and a failure there only adds a warning, because the next reading evaluates the alerts again anyway.
- **Alerts come from changes, not levels.** A metric that stays out of range keeps its one alert open; it doesn't open a new one every 5 seconds. Only crossing a limit, in either direction, writes anything.
- **Late readings are stored, not judged.** A reading older than the tank's latest one is saved for the chart, but it doesn't open or close alerts, so an old reading that arrives late can't reopen an incident that is already over.

## Life-Support Simulation

The simulator keeps the dashboard busy without a real room of tanks behind it. It is stopped by default. Start and stop it with the **Start simulator** button in the dashboard header.

Every 5 seconds it sends one reading for every tank, and the reading depends on that tank's equipment:

- **Heater.** On, the temperature settles at the middle of the profile's range. Off or in fault, it drifts toward a 21 °C room.
- **Air pump.** On, oxygen settles around 7.5 mg/L. Off or in fault, it falls by about 0.3 mg/L per reading.
- **Circulation pump.** On, flow is about 1,000 L/h and ammonia decays back toward 0.01 ppm. Off or in fault, flow is 0, ammonia rises by 0.012 ppm per reading, and pH slowly sinks.
- **Maintenance.** A water change cuts the tank's ammonia by 60%, and a buffer dose puts its pH back in the middle of the range.

On each tick, there is about a 5% chance that one running device fails, so something breaks roughly once every 20 ticks, or every couple of minutes. Equipment stays in fault until someone resets it, so an ignored failure keeps getting worse, just like a real one.

> **Note:** In live mode the simulator saves its made-up readings, alerts, and equipment faults to your GridDB Cloud database, under your container prefix. Use a dedicated prefix or database if you don't want sample data mixed with real data.

## Query Patterns and Examples

You can drive the whole app from the command line. Every dashboard action is a plain HTTP call to the Node.js server on port 3005, and every read ends in a fixed TQL query in the Python worker.

### Following one request end to end

Here is what happens when you ask for the last hour of one tank's readings:

1. **The client calls the API:** `GET /api/tanks/R01/telemetry?hours=1`.
2. **Node.js checks the input:** `AquariumService.telemetryHistory` makes sure the tank ID is one of the 12 and `hours` is a whole number from 1 to 168, and returns 400 if not.
3. **Node.js hands it to the worker:** it writes `{"operation":"telemetry_history","tankId":"R01","hours":1,"id":…}` as one line to the worker's stdin.
4. **The worker runs TQL:** `telemetry_history` in `aquarium.py` queries the `telemetry_R01` TimeSeries for rows newer than an hour ago, newest first, up to 1,000 rows.
5. **The worker replies:** it puts the rows in oldest-first order, works out the minimum, average, and maximum of each of the five metrics, and returns `{points, summary, limit, possiblyTruncated}`.

### Trying the API

Start the demo, then run these from another terminal, in order. The IDs are example UUIDs; use your own for new writes. Some commands use [jq](https://jqlang.org/) to pick out part of the response; install it, or drop the `| jq …` part to see the full JSON. The responses below come from a fresh demo run, and the alert IDs in yours will carry a different time.

1. **See the facility totals.** `/api/facility` returns every tank with its reading, equipment, and alerts, plus these totals. The demo starts with Q02's incident:

   ```bash
   curl -s 'http://127.0.0.1:3005/api/facility' | jq '.stats'
   ```

   ```json
   {"tanks":12,"reporting":12,"tanksInAlert":1,"activeAlerts":2,"unacknowledged":2,"equipmentFaults":1,"equipmentOff":0}
   ```

2. **Find and acknowledge the ammonia alert.** Returns 200 with the alert, now `acknowledged`. Sending it again returns the same alert with `replayed: true`:

   ```bash
   curl -s 'http://127.0.0.1:3005/api/facility' | jq -r '.tanks[].alerts[] | select(.metric == "ammonia") | .id'
   # Q02_ammonia_1797812195342
   curl -X POST http://127.0.0.1:3005/api/alerts/ack \
     -H 'Content-Type: application/json' \
     -d '{"alertId":"Q02_ammonia_1797812195342"}'
   ```

   ```json
   {"alert":{"id":"Q02_ammonia_1797812195342","tankId":"Q02","metric":"ammonia","value":0.14,"threshold":0.1,"openedAt":"2026-12-21T00:16:35.342Z","closedAt":null,"active":true,"acknowledged":true},"replayed":false,"warnings":[]}
   ```

3. **Reset the pump.** Returns 201 with the pump back `on`. Sending the same command again returns 200 with `replayed: true`; sending the same `commandId` with `"state":"off"` returns 409:

   ```bash
   curl -X POST http://127.0.0.1:3005/api/equipment \
     -H 'Content-Type: application/json' \
     -d '{"commandId":"5b5207cb-92ab-491e-b410-132535258ba1","equipmentId":"Q02-PUMP","state":"on"}'
   ```

   ```json
   {"equipment":{"id":"Q02-PUMP","tankId":"Q02","kind":"PUMP","state":"on","updatedAt":"2026-12-21T00:16:50.730Z"},"changed":true,"replayed":false,"warnings":[]}
   ```

4. **Log a water change.** Returns 201; the same `logId` again returns 200 with `replayed: true`:

   ```bash
   curl -X POST http://127.0.0.1:3005/api/maintenance \
     -H 'Content-Type: application/json' \
     -d '{"logId":"7b5207cb-92ab-491e-b410-132535258ba1","tankId":"Q02","kind":"water_change","note":"30% change"}'
   ```

   ```json
   {"log":{"id":"7b5207cb-92ab-491e-b410-132535258ba1","timestamp":"2026-12-21T00:16:50.758Z","tankId":"Q02","kind":"water_change","note":"30% change"},"replayed":false,"warnings":[]}
   ```

5. **Send a good reading for Q02.** This is what the tank's controller would send once the pump is running. Flow and ammonia are back in range, so both alerts close:

   ```bash
   curl -X POST http://127.0.0.1:3005/api/telemetry \
     -H 'Content-Type: application/json' \
     -d "{\"tankId\":\"Q02\",\"temperature\":26.0,\"ph\":7.5,\"oxygen\":7.4,\"ammonia\":0.06,\"flow\":1010,\"timestamp\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}"
   ```

   ```json
   {"tankId":"Q02","reading":{"timestamp":"2026-12-21T00:16:50.000Z","temperature":26,"ph":7.5,"oxygen":7.4,"ammonia":0.06,"flow":1010},"breaches":[],"opened":[],"closed":["Q02_ammonia_1797812195342","Q02_flow_1797812195342"],"warnings":[]}
   ```

6. **Send a warm reading for a reef tank.** 28.6 °C is above the reef limit of 27 °C, so a temperature alert opens. Send the exact same reading again (same timestamp) and the response lists the breach but opens nothing: the reading overwrote itself, and the alert was already open.

   ```bash
   TS=$(date -u +%Y-%m-%dT%H:%M:%SZ)
   curl -X POST http://127.0.0.1:3005/api/telemetry \
     -H 'Content-Type: application/json' \
     -d "{\"tankId\":\"R01\",\"temperature\":28.6,\"ph\":8.1,\"oxygen\":7.2,\"ammonia\":0.01,\"flow\":980,\"timestamp\":\"$TS\"}"
   ```

   ```json
   {"tankId":"R01","reading":{"timestamp":"2026-12-21T00:16:51.000Z","temperature":28.6,"ph":8.1,"oxygen":7.2,"ammonia":0.01,"flow":980},"breaches":["temperature"],"opened":["R01_temperature_1797812211000"],"closed":[],"warnings":[]}
   ```

   Readings more than 7 days old or more than 5 minutes in the future are rejected, and so is any value a probe can't produce: `"ph":15` returns 400 `ph must be a number from 0 to 14`.

7. **Read the tank's history.** Returns the readings, oldest first, and a summary per metric:

   ```bash
   curl -s 'http://127.0.0.1:3005/api/tanks/R01/telemetry?hours=1' | jq '.summary.temperature'
   ```

   ```json
   {"min":25.5,"max":28.6,"avg":27.05}
   ```

8. **See the event feed and the facility history.**

   ```bash
   curl 'http://127.0.0.1:3005/api/events'
   curl 'http://127.0.0.1:3005/api/history?hours=24'
   ```

   ```json
   [{"id":"R01_temperature_1797812211000_open","timestamp":"2026-12-21T00:16:51.000Z","type":"alert_open","tankId":"R01","subject":"temperature","detail":"28.6 (limit 27)"},
    {"id":"7b5207cb-92ab-491e-b410-132535258ba1_maintenance","timestamp":"2026-12-21T00:16:50.758Z","type":"maintenance","tankId":"Q02","subject":"water_change","detail":"30% change"},
    {"id":"5b5207cb-92ab-491e-b410-132535258ba1","timestamp":"2026-12-21T00:16:50.730Z","type":"equipment","tankId":"Q02","subject":"Q02-PUMP","detail":"on"}, …]
   ```

   Events are sorted by timestamp, newest first. Notice the equipment event: its ID is the `commandId` itself, which is how the worker recognises a retried command.

### TQL used by the worker

All reads go through `container.query(tql).fetch()` in `python/aquarium.py`. The browser never sends TQL: each query is written into the worker, and the only values put into it are a validated tank ID or a validated whole number (`hours`).

| Purpose | Container | TQL | Used for |
| --- | --- | --- | --- |
| Tanks | `tanks` | `SELECT * ORDER BY tank_id ASC LIMIT 65` | The 12 tiles, in order |
| Profiles | `profiles` | `SELECT * LIMIT 65` | Safe ranges per tank |
| Equipment | `equipment` | `SELECT * ORDER BY equipment_id ASC LIMIT 1001` | Status dots, fault counts, simulator |
| All open alerts | `alerts` | `SELECT * WHERE active LIMIT 1001` | Alerts per tank and totals |
| Open alerts for one tank | `alerts` | `SELECT * WHERE active AND tank_id = 'Q02' LIMIT 1001` | Opening and closing alerts on each reading |
| Recent maintenance | `maintenance` | `SELECT * ORDER BY timestamp DESC LIMIT 500` | Last job per tank |
| Latest reading | `telemetry_<tank>` (TimeSeries) | `SELECT * ORDER BY timestamp DESC LIMIT 1` | Each tile's values, and spotting late readings |
| Reading window | `telemetry_<tank>` (TimeSeries) | `SELECT * WHERE timestamp > TIMESTAMPADD(HOUR, NOW(), -1) ORDER BY timestamp DESC LIMIT 1000` | The metric charts |
| Recent events | `events` | `SELECT * ORDER BY timestamp DESC LIMIT 100` | `/api/events` |
| Facility window | `facility` (TimeSeries) | `SELECT * WHERE timestamp > TIMESTAMPADD(HOUR, NOW(), -24) ORDER BY timestamp DESC LIMIT 1000` | `/api/history` |

A few patterns are worth noticing:

- **Query the open alerts, not all alerts.** Closed alerts stay in the container forever, but `WHERE active` means GridDB sends back only the handful that are open. The app doesn't create an index on `alerts`, so GridDB may still have to look through the closed rows to find them; add one on `active` or `tank_id` if the container grows large.
- **One container per tank.** "Latest reading for Q02" and "last hour for Q02" only scan Q02's rows. The container name is built from a validated tank ID, never from raw input.
- **One row past the limit.** The open-alert query fetches 1,001 rows. If more than 1,000 alerts are open at once, the worker stops with an error instead of quietly evaluating only some of them.
- **Keys instead of queries.** Alerts, equipment, and maintenance have stable IDs, so acknowledging, switching, and retrying fetch them with `get(key)` and need no TQL at all.

## Production Integration

The readings here come from the simulator. In a real installation they come from the tanks: probes for temperature, pH, dissolved oxygen, and ammonia, plus a flow meter, wired to a controller per tank or to a gateway that collects them over MQTT and posts each reading to `/api/telemetry` with its own timestamp. Equipment commands go the other way, to smart plugs or a relay board, and the controller reports a fault back when a pump stops drawing current or a heater trips. An open alert should page the keeper on call rather than wait for someone to look at the screen.

Before that, keep credentials, raw TQL, and container selection off the browser, and add authentication per device and per operator, HTTPS, rate limits, and data retention for the telemetry containers. The API only accepts writes from loopback origins, which is fine for a local tool but is not authentication. Probes drift, too, so a real system also needs a calibration log per probe and a way to tell a failing sensor from a failing tank.

Two operational notes. Each reading costs several round trips: read the tank and its profile, read the latest reading, write the reading, read the open alerts, and write any changes. The worker already keeps its containers open, but over a public Cloud route the rest still adds up, so batch readings per gateway or cache profiles and open alerts in the worker as the room grows. And a native timeout kills the worker on purpose, because the write outcome is unknown; the API then fails every request until it is restarted.

## Future Work

- Rate-of-change alerts: warn when temperature is falling fast, before it leaves the range.
- Automatic responses: switch on a backup heater or pump when the main one faults.
- Dosing and maintenance schedules, with reminders when a water change is overdue.
- Daily reports with TQL aggregations such as `TIME_AVG` and `MAX` on the telemetry containers.
- Per-species profiles, so a tank's safe ranges follow what actually lives in it.

## Conclusion

In this tutorial, we built a life-support monitor that watches five water metrics across 12 tanks and turns every excursion into an alert with a clear start and end. Each reading becomes one row in that tank's own GridDB TimeSeries, and alerts, equipment, and maintenance live in Collections that the dashboard reads back every 5 seconds.

A few design choices hold it together. Readings are the source of truth: they are saved first, and alerts are derived from them, so a failed alert write is repaired by the next reading. Alerts open and close only when a value crosses a limit, so the feed shows each incident once, and the alert rows keep a permanent record of how long each tank was in trouble. And every write is safe to retry, using the sensor's own timestamp for readings, an alert ID built from that timestamp, and caller-picked IDs for equipment commands and maintenance.

The same pattern carries beyond aquariums. Anything that keeps a living system inside safe limits with equipment you can switch, such as greenhouses, hydroponic farms, cold rooms, or server rooms, fits the same design: per-unit TimeSeries for the readings, Collections for the state, and alerts derived from crossings.

## Related Documentation

- GridDB Python client: <https://github.com/griddb/python_client>
- Connecting to GridDB Cloud from a local environment: <https://www.griddb.net/en/blog/connecting-to-griddb-cloud-v3-2-from-your-local-dev-environment-no-vpn-no-vnet-peering/>
- GridDB data model (Collections vs TimeSeries): <https://docs.griddb.net/architecture/data-model.html>
