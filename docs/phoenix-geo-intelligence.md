# Phoenix Geo Intelligence — contrato de UI integrada (v1)

**Estado:** base cartográfica nativa UI v1. No implica geocodificación, enrutamiento ni análisis espacial de servidor.
Forma parte de Phoenix Universal Mission Engine; no es una aplicación separada.

## Entrega cartográfica nativa con herramienta real

El motor contiene el visor React `GeoMap`, pero un mapa NO se publica simplemente
porque la respuesta de Kira afirme que existe. Para geografías reales, Kira
llama a `phoenix_geo_map` con `title`, `map.source` y capas WGS84 verificadas.
El resultado proyecta un artefacto persistente con MIME
`application/vnd.phoenix.geo+json` dentro del chat; utiliza el mismo visor
que los bloques `generative-ui`. El recibo `artifactId` confirma emisión
del contrato, **no** un clic ni una captura de pantalla del cliente.

No usar `phoenix_scene_map` para República Dominicana o mapas reales.
Si una investigación no ofrece coordenadas verificables ni estadísticas
territoriales comparables, Kira debe declarar esa limitación y no inventar
puntos, polígonos, tasas provinciales o clasificaciones. En particular,
resultados de una muestra local de hipertensión no representan automáticamente
el conjunto de una provincia.

El aviso de falta de mapa en el chat distingue un posible artefacto separado
de la falta de un bloque dentro del propio mensaje. Su botón solicita
`phoenix_geo_map` para geografía real y `phoenix_scene_map` únicamente
para mundos ficticios.

## Generación desde Kira

Cuando haya **coordenadas verificadas** y el usuario requiera una visualización espacial, Kira puede entregar un bloque de código **generative-ui**:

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

Solo se aceptan `geo_map` validos. Coordenadas y geometrías se expresan en orden **[longitud, latitud] (WGS84)**; la vista se define con `center: {lng,lat}`. Capas: `points`, `line`, `polygon`, `heat`. `heat` v1 es simbología circular, no interpolación de densidad. El mapa real ofrece zoom, desplazamiento, visibilidad de capas, selección, etiquetas, contexto hacia el compositor de Kira y exportaciones GeoJSON, CSV y SVG vectorial. El SVG carece de basemap raster y declara esa limitación para prevenir confusiones en informes.

`conversationId` **debe** ser el ID real y estable del contexto conversacional; jamás reutilizar uno genérico entre sesiones. Persiste únicamente el centro y el zoom localmente bajo una clave aislada por conversación y mapa. La especificación es parte del propio mensaje, por lo que permanece en el historial y puede ser regenerada. Los datos se obtienen de documentos o conectores mediante las herramientas existentes: no deben inventarse lugares, cifras ni rutas.

Para informes académicos, exportar SVG y adjuntar leyenda completa, fuente, fecha, unidad, sistema de coordenadas y método. Los informes se componen mediante el flujo editorial/PDF existente; el componente no asegura generar PDF por sí solo. Se prioriza SVG de geometrías y GeoJSON para reproducibilidad.

## Límites y extensiones

- Primer render sin nueva dependencia npm, teselas raster de OpenStreetMap sujetas a su política, atribución visible y sin descarga offline. Para uso comercial intenso, configurar un proveedor licenciado o un servidor propio antes de producción.
- Carga máxima 12 capas / 3 000 geometrías / 400 vértices por entidad. Agregaciones extensas: backend futuro con PostGIS/H3/deck.gl, no ejecutarlas silenciosamente en el navegador.
- La interacción no otorga a los modelos permisos ni acceso a ubicación del dispositivo. Selección solo añade texto al compositor, sin acciones silenciosas.
- Acceso espacial y geocodificación externos solo con proveedores autorizados, consentimiento y trazabilidad. Evitar identificar pacientes mediante puntos o áreas pequeñas.
- Roadmap pendiente: motor geocodificador, ruteo/isócronas, estadísticas espaciales agregadas, exportador de PDF integrado, mapas 3D/PMTiles, capas temporales e integración bidireccional con datasets persistentes del host.

## Criterios de aceptación v1

Validar especificaciones inválidas sin ejecutar código, dos conversaciones con IDs distintos, carga visible de teselas con red, desplazamiento y zoom, selección que alimenta el compositor, desactivación de capas, SVG vectorial, GeoJSON válido, CSV protegido contra inyección de fórmulas y aislamiento de viewport en localStorage.

La UI aplica **automáticamente el ID real de la sesión** desde `AssistantNodeView` al renderer; el campo opcional de la especificación no puede sustituir ni invalidar el aislamiento del host. También puede renderizarse un artefacto JSON con MIME `application/vnd.phoenix.geo+json`, sin ejecutarse scripts.


## Compilador real de ubicaciones

Con coordenadas verificadas en un CSV (columnas `latitud`, `longitud`, `nombre`, `ventas`/ `valor`) o en GeoJSON, el comando del motor universal permite generar la especificación cartográfica:

```powershell
pnpm geo --input datos.geojson --output mapa.geo-map.json --source "Registro oficial" --title "Análisis territorial" --theme research --polarity neutral --report mapa-metodo.md
pnpm test:geo
```

El CSV también acepta encabezados en inglés. Polaridad opcional:
`higher-better` (cifras altas verdes), `higher-worse` (cifras altas rojas), `neutral` (sin interpretar la métrica).
Nunca asumir que alta incidencia = buen rendimiento; la dirección es una decisión explícita del estudio.
Usar el JSON como archivo entregable y el Markdown como metodología de un informe científico.
Los cálculos actuales son descriptivos; la distancia por carretera, isócronas y análisis epidemiológico ajustado por población todavía requieren módulos específicos.


## Navegación local con OSRM (automóvil)

El visor geográfico permite elegir origen y destino entre los puntos verificados,
invertirlos, calcular distancia y tiempo, ver la geometría vial íntegra y consultar
las maniobras en español. No utiliza el servidor público de demostración de OSRM.
El navegador se conecta exclusivamente a http://127.0.0.1:17891 al pulsar **Cómo llegar**.
El motor real se prepara bajo demanda, no durante el inicio general de PHOENIX.

Requiere Docker operativo, una imagen oficial de OSRM fijada a v5.27.1 y un
extracto regional OSM PBF obtenido de una fuente autorizada (por ejemplo Geofabrik).
El script no instala Docker ni sobrescribe un dataset existente.

    node scripts/phoenix-geo-local-engine.mjs doctor
    node scripts/phoenix-geo-local-engine.mjs prepare --pbf "ruta/al/extracto.osm.pbf"
    node scripts/phoenix-geo-local-engine.mjs start
    node scripts/phoenix-geo-local-engine.mjs doctor

El grafo persiste en ~/.phoenix/geo/osrm, fuera del runtime de actualizaciones.
Se puede usar --data-dir al preparar y arrancar un dataset separado. El puerto
se publica exclusivamente en loopback. Para detener/reanudar el contenedor use
stop/resume. El diagnóstico de una carretera cercana a Santiago es solo una
prueba parcial de respuesta, no una certificación de cobertura regional.

El mapa base conserva atribución OpenStreetMap y necesita conectividad a sus
teselas; OSRM calcula rutas con datos locales, sin tráfico en tiempo real.
No incluye por ahora geocodificación offline, peatones, bicicletas, navegación
GPS continua ni teselas offline. Una ruta inválida no se reemplaza por una línea recta.
En clientes remotos, loopback corresponde al equipo del navegador; el servicio debe
estar allí o deberá configurarse un canal de Host autenticado en una entrega posterior.
