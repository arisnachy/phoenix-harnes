# Phoenix Geo Intelligence: Integrated UI contract (v1)

English | [中文](phoenix-geo-intelligence.zh.md)

**Status:** Native mapping UI v1. This does not provide server-side geocoding, routing, or spatial analysis. It is part of Phoenix Universal Mission Engine, not a separate application.

## Native map delivery through a real tool

The engine includes the React `GeoMap` viewer, but it does not publish a map just because Kira says one exists. For real geography, Kira calls `phoenix_geo_map` with `title`, `map.source`, and verified WGS84 layers. The result projects a persistent artifact into chat with MIME type `application/vnd.phoenix.geo+json`, using the same viewer as `generative-ui` blocks. The `artifactId` receipt confirms that the tool emitted the artifact contract, **not** that anyone clicked it or that the client captured a screenshot.

Do not use `phoenix_scene_map` for the Dominican Republic or other real maps. If research supplies neither verifiable coordinates nor comparable regional statistics, Kira must disclose the limitation and not invent points, polygons, provincial rates, or rankings. In particular, a local hypertension sample does not automatically represent the entire province.

The chat's missing-map notice distinguishes a possible standalone artifact from a missing block in the message itself. Its button requests `phoenix_geo_map` for real geography and `phoenix_scene_map` only for fictional worlds.

## Generating a map from Kira

When **verified coordinates** are available and the user needs a spatial visualization, Kira can return a **generative-ui** code block:

```generative-ui
{
  "component": "geo_map",
  "version": 1,
  "props": {
    "id": "sucursales-octubre",
    "conversationId": "id-opcional-si-se-conoce",
    "title": "Rendimiento de sucursales",
    "subtitle": "Selección territorial",
    "theme": "business",
    "source": "Archivo de sucursales proporcionado por el usuario",
    "updatedAt": "2026-10-20",
    "metric": "Ventas",
    "center": { "lng": -70.704, "lat": 19.451 },
    "zoom": 11,
    "layers": [
      {
        "id": "puntos", "name": "Sucursales", "kind": "points",
        "features": [
          {"id":"s-1","label":"Sucursal A","coordinates":[[-70.704,19.451]],"value":120,"color":"#15926b"}
        ]
      }
    ]
  }
}
```

Only valid `geo_map` specifications are accepted. Coordinates and geometries use **[longitude, latitude] (WGS84)** order; the view is set with `center: {lng,lat}`. Layers: `points`, `line`, `polygon`, and `heat`. In v1, `heat` represents values with circles, not density interpolation. Real maps support zooming, panning, layer visibility, selection, labels, sending context to Kira's composer, and exports as GeoJSON, CSV, and vector SVG. The SVG has no raster basemap and states this limitation to prevent misleading reports.

`conversationId` **must** be the real, stable ID of the conversational context. Never reuse a generic ID across sessions. Only map center and zoom persist locally, under a key isolated by conversation and map. The specification is part of the message, so it remains in history and can be regenerated. Existing tools retrieve data from documents or connectors; do not invent places, figures, or routes.

For academic reports, export SVG and attach the full legend, source, date, unit, coordinate system, and method. Use the existing editorial and PDF workflow to compose reports; the component itself does not guarantee PDF generation. Prefer vector geometry SVG and GeoJSON for reproducibility.

## Limits and extensions

- No new npm dependency for the initial render. OpenStreetMap raster tiles are subject to its use policy, with visible attribution and no offline downloading. Configure a licensed provider or a self-hosted server before production for intensive commercial use.
- The limits are 12 layers, 3,000 geometries, and 400 vertices per feature. Large aggregations belong in a future backend using PostGIS, H3, or deck.gl; do not run them silently in the browser.
- Map interaction does not grant models new permissions or access to the device's location. Selection only adds text to the composer; it does not silently trigger actions.
- External spatial access and geocoding require authorized providers, consent, and traceability. Avoid identifying patients through precise points or small areas.
- Pending work includes a geocoding engine, routing and isochrones, aggregated spatial statistics, integrated PDF export, 3D maps and PMTiles, time layers, and two-way integration with host-persisted datasets.

## v1 acceptance criteria

Verify that invalid specifications do not execute code, conversations with different IDs remain isolated, tiles are visible when online, panning and zooming work, selections populate the composer, layers can be disabled, exports include vector SVG and valid GeoJSON, CSV exports protect against formula injection, and viewport state is isolated in `localStorage`.

The UI **automatically passes the real session ID** from `AssistantNodeView` to the renderer. The optional specification field cannot override or invalidate host isolation. A JSON artifact with MIME type `application/vnd.phoenix.geo+json` can also render without executing scripts.

## Compiling real locations

Given verified coordinates in a CSV (columns `latitud`, `longitud`, `nombre`, and `ventas` or `valor`) or in GeoJSON, the universal engine's command can generate the map specification:

```powershell
pnpm geo --input datos.geojson --output mapa.geo-map.json --source "Registro oficial" --title "Análisis territorial" --theme research --polarity neutral --report mapa-metodo.md
pnpm test:geo
```

The CSV also accepts English headers. Optional metric direction: `higher-better` (higher figures are green), `higher-worse` (higher figures are red), or `neutral` (do not interpret the metric). Never assume that higher incidence means better performance; the study must explicitly define the direction. Deliver the JSON and use the Markdown as the methodology for a scientific report. Current calculations are descriptive; road distance, isochrones, and population-adjusted epidemiological analysis still require dedicated modules.
