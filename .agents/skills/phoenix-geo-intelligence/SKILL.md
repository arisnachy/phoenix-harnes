---
name: geo-intelligence
description: >-
  Use whenever the user wants a geographic map, addresses, point locations,
  choropleth or heat layers, neighborhood analysis, real-world routes,
  delivery coverage, GIS, census/statistics by territory, H3/PostGIS, 3D
  geographic visualization,
  or a publication-ready cartographic PDF.
---

# Phoenix Geo Intelligence — Universal Mission Engine capability

Phoenix is universal. Geographic mapping is a reusable capability for research,
business, logistics, healthcare, policy, statistics, tourism and reporting.
Kira should infer the user's natural intent and choose a sensible output
without asking the user to specify an engine or JSON schema.

## Conversation contract

For unqualified maps, streets, directions, real cities, routes and places, use geographic maps by default. Never render them using Game Studio or the fantasy atlas. For navigation publish verified origin/destination point layers with `phoenix_geo_map`; the same native viewer exposes local OSRM driving directions, without a public demo routing endpoint. When local routing is not ready, report that state and offer the local engine setup; do not invent a road route. Setup and diagnostics: `node scripts/phoenix-geo-local-engine.mjs doctor`, `prepare --pbf <regional .osm.pbf>`, `start`. Preparing data and launching containers require user authorization. The map tiles remain independently sourced from OpenStreetMap; the local router does not supply offline tiles, traffic, address search or GPS. Fictional interactive maps belong only to the explicitly requested fictional atlas or actual game engine.

## Publicación nativa REAL (requisito para mapas geográficos en el chat)

Cuando se pide crear o mostrar un mapa REAL en la conversación, llama a la
herramienta `phoenix_geo_map`. No equivale a ejecutar el CLI `geo`,
rebuscar indefinidamente en un navegador ni describir una futura visualización.
La herramienta emite el MIME `application/vnd.phoenix.geo+json` que el visor
`GeoMap` del chat reconoce directamente. Resuelve la intención del usuario,
obtén las coordenadas WGS84 y fuentes verificadas, y llama a la herramienta
con `title` y `map`, incluidos `source`, `layers`, `features` y, para
variables médicas, `metric` (definición, unidad, población). La herramienta
ajusta el visor a los datos geográficos válidos; el usuario ve zoom, capas,
selección, leyenda y exportaciones. El ID del artefacto acredita emisión,
no demuestra captura o interacción visual real.

**Caso de hipertensión RD:** tres bateyes estudiados en Puerto Plata NO
equivalen a la provincia completa. Una muestra de 379 adultos no permite
fabricar una tasa ni un ranking por provincias. Los puntos deben representar
ubicaciones realmente identificadas en la evidencia, no centroides de
localidades supuestos. Si los bateyes no tienen coordenadas verificables, o
los valores subnacionales no son comparables, explica que NO se puede
publicar fielmente el mapa solicitado; ofrece metadatos, tabla o nota
epidemiológica y solicita una fuente suficiente, sin construir un mapa falso.

- `phoenix_geo_map`: geografía REAL; publica artefacto nativo con contrato.
- `phoenix_scene_map`: SOLO mundos ficticios; no usarlo para RD real.
- `generative-ui` con `geo_map`: alternativa válida si se incluye realmente
  el JSON declarativo completo en el mensaje y el renderer lo acepta.
- Fallo o ausencia de artefacto: informar la causa. No afirmar «publicado
  arriba», «funciona» ni «clic comprobado» sin evidencia de pantalla.


- Prefer an interactive geo_map block (version 1) **inside the same chat**
  when the goal is exploration or choosing places; preserve surrounding
  human-friendly explanation and allow map selection back into the composer.
- For finished studies create reproducible GeoJSON, a geo-map.json, data
  tables, statistics and a PDF, with clean legend, source, unit, date,
  coordinate system and methods. Use the native map's PDF export button
  or the CLI PDF command. Avoid giant raw JSON walls in the chat.
- For one location: marker + address and verified point. For travel: **real
  provider route**, never a straight line described as a driving route.
  For territorial statistics: use actual data and color by declared metric
  and polarity; do not invent denominators, regions, boundaries or claims.
- Bind each map to the **actual conversation/session ID** through the chat UI.
  Do not reuse MiniBrowser state across conversations. Persist datasets in a
  durable workspace directory; never trust staging as permanent storage.
- Access private location data only with authorization; do not send clinical
  case addresses, precise locations of patients, secrets or private household
  records to external providers without informed consent. Prefer aggregated
  reporting with minimum-size thresholds for sensitive data.

## Existing tools (check executable availability first)

Convert CSV or GeoJSON with real coordinates to a map with metadata and PDF:

    pnpm geo --input datos.geojson --output mapa.geo-map.json --source "Fuente real" --title "Análisis territorial" --theme research --polarity neutral --report metodo.md --pdf mapa.pdf
    pnpm test:geo

Nominatim-compatible geocoding (requires a privately configured instance or
licensed provider; do **not** call nominatim.openstreetmap.org for generic
Phoenix geocoding, and do not use forbidden autocomplete/bulk lookup):

    pnpm geo:operations geocode --address "DIRECCION" --endpoint https://geocodificador-autorizado.example --output lugares.geojson
    pnpm geo:operations reverse --position "[-70.7,19.45]" --endpoint https://geocodificador-autorizado.example

Actual OSRM geometry/distance/duration from a configured routing service:

    pnpm geo:operations route --input paradas.json --profile driving --endpoint https://router-autorizado.example --output ruta.geojson

Spatial database (requires PostgreSQL, PostGIS, psql and account configured
via PG* environment vars; H3 also requires h3/h3_postgis extension):

    pnpm geo:db init
    pnpm geo:db import --workspace proyecto --scene mapa1 --input datos.geojson
    pnpm geo:db hex --workspace proyecto --scene mapa1 --size 500 --map hex.geo-map.json --output hex.geojson
    pnpm geo:db h3 --workspace proyecto --scene mapa1 --resolution 8 --map h3.geo-map.json --output h3.geojson

The geo_map UI can represent points, routes/lines, polygons and circles;
supports layer visibility, color metrics, 2D/3D thematic extrusions, selections,
CSV/GeoJSON/SVG/PDF export. The 3D mode is a projected thematic surface: it
does NOT claim DEM-accurate terrain altitude without actual DEM data.
The Node PDF and chat PDF contain source-attributed vector geography rather
than pretending to show unlicensed raster map tiles.  Do not claim PostGIS,
routing, geocoding, H3, live GPS, real-time traffic or publication unless a
real response was obtained and checked.

Use the tools already connected to Phoenix for data collection and authorized
geocoding; do not ask for provider credentials in public chat. If a provider
is not configured, preserve the project, explain exactly what configuration is
missing, and continue completing the parts that can be executed offline.

## Report quality gate

Check underlying data and statistical definitions; never silently use sums
for rates, count of points for prevalence or reverse polarity of heat colors.
Record source/year/unit/denominator and spatial resolution. For H3 geometry
the PostGIS H3 extension is authoritative, not a planar imitation.
Always distinguish 2D basemap, map 3D extrusions and actual DEM terrain.
Validate output PDFs and GeoJSON before declaring them ready.


## Mapas ficticios y narrativos (Isla Bruma, mundos de fantasía, videojuegos)

**Ruta de entrega obligatoria:** `phoenix_scene_map` publica el contrato
validado como un artefacto inline real, no solamente texto. Usa
`phoenix_scene_map({title:"Isla Bruma",demo:true})` para un ejemplo de
fantasía. Confirma solo emisión con artifactId, nunca render visual sin
comprobación del cliente.

**No usar geo_map con OpenStreetMap para mundos inventados.** En su lugar,
emitir un componente `scene_map` en un bloque de respuesta **`generative-ui`**
válido (o artefacto JSON con MIME `application/vnd.phoenix.scene-map+json`).
Es un motor SVG interactivo nativo que funciona sin internet ni navegador.

Para un mapa ficticio solicitado en el chat, **entregar el mapa renderizable
en el mismo turno**, no solo declarar «lo publiqué». Ejemplo MÍNIMO — adaptar
nombres, historia y puntos a la solicitud del usuario:

```generative-ui
{"component":"scene_map","version":1,"props":{"id":"isla-bruma","title":"Isla Bruma","subtitle":"Atlas exploratorio de un mundo imaginario","theme":"fantasy","description":"Cartografía narrativa ficticia, no geografía real.","places":[{"id":"puerto","name":"Puerto de la Niebla","x":22,"y":67,"kind":"port","description":"El puerto donde llegan las barcas al amanecer."},{"id":"bosque","name":"Bosque Susurrante","x":37,"y":62,"kind":"forest","description":"Árboles milenarios y senderos cubiertos de musgo."},{"id":"torre","name":"Torre del Viento","x":66,"y":32,"kind":"tower","description":"Una torre antigua domina los pasos montañosos."},{"id":"ruinas","name":"Ruinas del Alba","x":68,"y":69,"kind":"ruins","description":"Restos de un santuario perdido."},{"id":"ciudad","name":"Ciudad de Sal","x":52,"y":49,"kind":"city","description":"Capital de los cartógrafos de Bruma."}],"routes":[{"from":"puerto","to":"bosque","label":"Senda de musgo"},{"from":"bosque","to":"ciudad"},{"from":"ciudad","to":"torre"},{"from":"ciudad","to":"ruinas"}]}}
```

Parámetros estrictos: lugares en coordenadas artísticas `x,y` entre 5 y
95 (no latitud/longitud), tipos `city`, `port`, `forest`, `mountain`,
`ruins`, `castle`, `tower`, `temple`, `cave`, `village`, 2 a 35
lugares, con `description` para cada uno. Se pueden añadir
`coast` como 8 a 64 pares `[x,y]` y `routes` entre identificadores
válidos. Evita iniciar navegadores. El usuario puede seleccionar sitios,
consultarlos a Kira y exportar SVG vectorial.

**Regla anti-falsos positivos:** Si no se ha entregado explícitamente
el bloque `scene_map`/artefacto válido y no hay evidencia del render,
NO responder «publicado», «probado» o «funciona». Entregar el contrato
nativo y comprobar lo emitido en el transcript. Si no se puede verificar
el clic, comunicar esa limitación, pero no confundir emisión de JSON
con render confirmado. Nunca sustituir el mapa solicitado por una
descripción de lo que supuestamente creaste.
