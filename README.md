# Aquarium Life-Support Monitoring System

A live dashboard for the life-support systems of 12 aquarium tanks (reef, freshwater, quarantine). Each tank streams temperature, pH, dissolved oxygen, ammonia, and pump flow. A reading outside the tank's safe range opens an alert, and the first reading back in range closes it. Operators acknowledge alerts, switch pumps, heaters and air pumps, and log maintenance. A React dashboard talks to a Node.js server, which stores tanks, equipment, alerts, maintenance, and per-tank telemetry in GridDB Cloud through GridDB's native client.

## 3D tank room

The **Grid / 3D** switch in the header swaps the tank grid for a 3D room built with three.js. Each tank's water takes its zone's colour and turns amber near a limit or red in alert. Fish slow down when the pump stops and crowd the surface when oxygen is low. Bubbles run only while the air pump is on, and the heater glows while it heats. Three lamps on each stand show pump, heater and air, and blink red on a fault. Click a tank, or its button in the strip along the bottom, to fly to it and open its panel; drag to orbit and scroll to zoom. three.js is loaded only when the 3D view is opened, and the choice is remembered.

## Quick start (demo mode, no GridDB)

```bash
cd apps
npm install
npm run dev:demo
```

Open http://127.0.0.1:3005 and press **Start simulator**. Demo mode keeps everything in memory and starts with a failed pump in tank Q02.

## Run against GridDB Cloud

```bash
cd apps
npm run setup:mac                                  # JDK, Maven, Python venv, public JARs
npm run install:cloud-jar -- /path/to/griddb-cloud.rpm
cp native-bridge/.env.example native-bridge/.env   # then fill in your GridDB Cloud details
npm run doctor
npm run init                                       # create containers
npm run seed                                       # profiles, tanks, equipment, first readings
npm run dev
```

## Tests

```bash
cd apps
npm test        # Node tests (demo store + HTTP API) and Python tests (aquarium.py with an in-memory store)
npm run check   # JavaScript and Python syntax
```

See [docs/data-model.md](docs/data-model.md) for the containers and [blogs/aquarium-life-support-monitoring/blog.md](blogs/aquarium-life-support-monitoring/blog.md) for the tutorial.
