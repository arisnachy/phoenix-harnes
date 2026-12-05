# PHOENIX Genesis: institutional readiness brief

English | [中文](phoenix-genesis-readiness-brief.zh.md)

PHOENIX Genesis can generate a **reproducible draft** for management, planning teams, and department heads to see what still needs investigation before digitizing or setting up services.

The brief combines only information recorded in Genesis: the institutional interview, units, inventory, software, budgets, the department catalog, and assessments of whether those departments exist.

**It is not an approved POA/POE, a service authorization, or a regulatory report.** It neither queries external APIs nor invents values.

## Two formats

- **Self-contained, printable light-theme HTML:** six indicators, a department assessment bar, progress by broad domain, prioritized pending actions, and declared costs by currency.
- **JSON:** a structured document with all research actions, sources, classifications, and a SHA-256 fingerprint for future integrations with dashboards, POA systems, audit tools, and data analysis.

The HTML escapes institutional content so malicious input is not interpreted as a script. It does not load fonts, images, or resources from the internet.

## Commands

Run these commands from PHOENIX with Node.js 24 or later and an already registered institution:

~~~powershell
node scripts/phoenix-genesis-readiness-cli.mjs summary hospital_ejemplo
node scripts/phoenix-genesis-readiness-cli.mjs html hospital_ejemplo C:\Informes\genesis_diagnostico.html
node scripts/phoenix-genesis-readiness-cli.mjs json hospital_ejemplo C:\Informes\genesis_diagnostico.json
~~~

On Windows, use absolute paths and an existing destination directory. Genesis **does not overwrite existing files**. Source data remains in the protected institutional database, outside the updater's temporary runtimes.

The `PHOENIX_GENESIS_DB` variable selects another authorized institutional database without copying it into the repository.

## Calculations and traceability

- **Interview coverage:** answered questions relative to the current discovery question set.
- **Reviewed and verified departments:** based on the hospital census of 60 reference entries, with status and evidence tracked separately.
- **Inventory and documentation:** sum of institutional counts without identifying employees or patients.
- **Priorities:** existing or outsourced departments without evidence, departments not yet interviewed, pending general responses, and legacy systems without integration permission.
- **Budget:** actual budget items entered, separated by currency and frequency; amounts are never converted without a verified exchange rate.
- **Source SHA-256:** a reproducible fingerprint of the inventory and census state used to produce the brief. When the facts change, the fingerprint changes.

The generation date does not change the source fingerprint. A brief without clinical departments is valid in other sectors and does not acquire 60 artificial hospital departments.

## Security considerations

Exports may contain operational data and department names. The institution must store them in an access-controlled, backed-up directory. Genesis creates files with restrictive permissions where the operating system honors them.

Do not add patient data, résumés, payroll records, or secrets to the preliminary Genesis database. Evidence labeled validated still requires professional review and custody rules. Submitting a report to the government, signing it, or granting official approval is outside this feature.

## Tests

~~~powershell
node --test scripts/phoenix-genesis-readiness-brief.test.mjs
~~~

The tests cover an initial brief without invented facts, existing departments without evidence, USD/DOP budgets, non-health sectors, protection against injected HTML, self-contained output, JSON, and prevention of accidental overwrites.
