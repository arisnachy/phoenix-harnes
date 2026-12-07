# PHOENIX Genesis: runnable demo and console diagnostics

English | [中文](phoenix-genesis-demo.zh.md)

Goal: test the **actual** console, institutional registry and reports using a **fully fictional** hospital, without connecting equipment, health records, people or production data.

## Reproducible PowerShell test

Run from the PHOENIX repository root with Node.js 24 or later:

~~~powershell
$demo = Join-Path $env:TEMP "phoenix-genesis-demo-manual"
pnpm genesis:demo $demo
~~~

The command requires a **new directory**. It refuses to overwrite an existing one; choose a different name if needed.

It produces:

- `genesis.sqlite`: a separate institutional database.
- `fuente_sintetica.txt`: synthetic evidence.
- `diagnostico.json`: diagnostics with a SHA-256 source fingerprint.
- `diagnostico.html`: a readable, standalone, printable report.
- `poa-borrador.json`: a sample annual operating plan (POA), never approved.
- `LEEME-DEMO.txt`: a guide to exploring the console.

### Open the console with the demo database

~~~powershell
$env:PHOENIX_GENESIS_DB = Join-Path $demo "genesis.sqlite"
$env:PHOENIX_GENESIS_ADMIN_TOKEN = node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
pnpm genesis
~~~

Open `http://127.0.0.1:8767/` on **the same computer** and enter the generated token. Select `hospital_genesis_demo`, then visit:

1. **Overview:** two sites, seven units and the recorded data.
2. **Hospital census:** three areas assessed, two backed by fictional evidence, and 57 unassessed. This is not a claim of 60 real services.
3. **Executive diagnostics:** priorities by area, documentation coverage and budgets. Download HTML or JSON from the console.
4. **Planning:** goals, indicators and a draft POA.
5. **Technology:** a demonstration HIS, with integration still pending.
6. **PHOENIX Network:** a LAN design. No instance is installed or connected.

**Note:** The 120 posts are fictional aggregate figures; the 45 beds and 34 occupied beds are test values only. No patients or medical records are created. USD and DOP amounts are hypothetical, without exchange quotes or currency conversion.

If `pnpm genesis` is already running, stop that console before starting another with the fictional database. Only one process can use port 8767 per address.

After the demo, close the console and remove `$demo` only if you confirm it is the test directory. The generator does not delete or modify the default institutional database.

## Kira/PHOENIX conversation prompt

After creating the demo with the commands above, paste this into PHOENIX and evaluate the result:

> Act as PHOENIX Genesis. Before answering, check whether you have real tools that can read the Genesis Console or its local API. Investigate the fictional hospital `hospital_genesis_demo` using the available tools and list its two sites, seven units, 120 posts, 45 test beds, three assessed areas, goals, budgets and priorities. Verify the evidence, statuses and a draft POA. Do not say any Fabric instance is connected or installed. If you cannot call the API or read the Genesis database from chat, say so explicitly and give me the console steps. Do not invent operations, metrics or access.

### Important limitation

The Genesis Console is a local HTTP service that only listens on `127.0.0.1`. It **does not automatically become a Kira chat tool**. The prompt also tests *tool routing*: if PHOENIX has no Genesis adapter for chat, it must not claim to have created or read records. The local console and CLI do provide runnable paths for testing the work.

The demo is not clinical validation or authorization to operate a hospital. Production still requires a role-based encrypted vault, advanced CAD/BIM/OCR interpretation, real HIS bridges, institutional authorization, workstation deployment, and signed official reports with acknowledgements.
