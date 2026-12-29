---
name: game-development
description: >-
  Use when creating, improving or debugging playable games: browser arcade, Snake, puzzles, 2D/3D,
  Game Boy, NES, SNES, Sega, PlayStation/PS1/PSX, GTA-style open worlds, Godot, Unity, Unreal,
  homebrew ROMs, controls, levels, game assets, audio, builds or playtesting.
---

# Crear y entregar videojuegos

## Seleccionar el motor y publicar el resultado real

El usuario solamente necesita pedir el juego en lenguaje natural. ANTES de crear archivos ejecuta el router de Game Studio con el género, estilo, calidad y entrega reales. Usa Godot como fuente única para juegos de plataformas, acción, consola y 3D, aun cuando se trate de un demo breve. Una demo reduce el alcance, no la exigencia visual. No sustituyas el proyecto Godot por un HTML dibujado a mano.

En la ruta Godot, crea el proyecto y assets reales, abre el motor, muestra su progreso con `phoenix_game` y `godot_live_dir`; exporta el mismo proyecto para el chat y la ventana externa con `godot_export_dir`. En la ruta ligera HTML autorizada por el router, publica el archivo autónomo dentro del workspace con `phoenix_game` y `file_path`; `html` inline queda reservado a archivos breves y no se mezcla con file_path.

Una vista previa no certifica un juego terminado. Debe arrancar con clic/toque/teclado según plataforma, responder a controles, permitir pausa/reinicio y mostrar el juego completo sin recortes. Juega y captura evidencia real; vincula la evidencia a los bytes exactos que se publican. Verifica assets, calidad visual, música original/autorizada y efectos, animaciones, escenarios, transiciones e intro. Corrige los defectos antes de aprobar; si existe un bloqueo real, conserva la vista previa claramente marcada y continúa el diagnóstico sin inventar resultados.

## Entrada por intención natural, sin instrucciones técnicas del usuario

El usuario solo pide el resultado: «haz un juego de carreras», «crea un juego tipo Double Dragon», «haz un RPG», «quiero un juego de misterio». **Kira interpreta el género, el estilo, el alcance y el destino razonable de la petición, sin pedir nombres de habilidades, rutas de archivos, nombres de herramientas, motores ni manifiestos.** El cargador de habilidades activa Game Studio al reconocer una solicitud explícita de crear un juego; la composición del juego sigue siendo libre y personalizada, no un catálogo de nombres de videojuegos. Nunca conviertas la plantilla de lucha callejera en la respuesta predeterminada de otros géneros.

Distingue solicitudes de diseño, explicación o crítica de las solicitudes de **crear**. Para crear, determina internamente el resultado mínimo jugable fiel al género: carreras requieren conducción y pista; puzles requieren reglas y solución; RPG requiere exploración, decisiones y progresión; beat-em-up requiere combate. Si el usuario pidió un nivel o demo, mantiene su calidad y género: usa el router; HTML5 solo para juegos ligeros, Godot para plataformas, acción, 2.5D, 3D y producción compleja. Si pidió un videojuego completo y profesional, produce el proyecto y recursos adecuados, con motor de autoría y pruebas reales; no lo rebajes silenciosamente a una demo.

El usuario no debe dirigir los pasos técnicos de Kira. Si hay un bloqueo concreto, busca una ruta viable sin perder el género ni el objetivo y reporta la capacidad específica que falta. Planificación, delegación y auditoría apoyan la entrega, **nunca la sustituyen**.

## Producción de una demo con calidad de consola

Una demo reduce el alcance, no la exigencia visual. Si se pide NES/SNES/Genesis/PS5/AAA, una referencia visual avanzada, personajes originales detallados o un plataformas/acción de calidad profesional, conserva Godot como fuente única. Una escena de muestra con geometría provisional jamás se presenta como arte final. Selecciona el perfil de dirección artística `production.qualityProfile` según lo solicitado: `retro-8bit`, `retro-16bit`, `stylized-2d`, `modern-2.5d`, `retro-3d` (PS1), `classic-3d` (PS2) o `cinematic-3d` (PS5). Mide calidad y rendimiento; no prometas equivalencia con un juego comercial completo.

Antes de gastar GPU, guarda el manifiesto real y ejecuta `node examples/game-studio/plan-game-assets.mjs manifest.json plan.json [assets.json]`. Registra production.artDirection (referencia, paleta, estilo de personajes y mundo, animación, sombreado e interfaz). Sigue runtimeArchitecture del plan: CharacterBody2D/3D, AnimatedSprite2D/AnimationPlayer/AnimationTree, CollisionShape y Area, RayCast, TileMapLayer/Parallax2D, WorldEnvironment y AudioStreamPlayer según el género. Intro con Control/AnimationPlayer o VideoStreamPlayer y .ogv nativo; WebM solo con extensión compatible verificada. Sigue las tareas pendientes por mundo: intro animada y salto al juego, música original/autorizada y efectos, actores con animación y referencias coherentes, terreno visible distinto del fondo y geometría física separada. Usa `level.geometry.walkableSurface`, `collisionShape`, `boundary`, `backgroundCollision:false` para escenarios de acción. Mantén los archivos de entrada, salida y las capturas por hito; genera solo lo que falte con las herramientas locales autorizadas. No inventes recursos ni registros de ejecución. Respeta si el usuario solicita explícitamente silencio, sin intro o un prototipo.

Para publicar avances usa el proyecto Godot real y `phoenix_game` con `godot_live_dir`; la entrega jugable web usa `godot_export_dir` del mismo proyecto. El modo HTML es únicamente para juegos realmente ligeros según `route`, no una imitación del proyecto Godot. Revisa el `productionReview.repairQueue`, corrige solo el componente afectado, prueba cada estado con GDA, verifica intro y transiciones, colisión y límites, enemigos, audio y rendimiento. Para cada hito usa `gda-runtime.mjs checkpoint --workspace RUTA --project PROYECTO --label intro` (cambia la etiqueta por ground-left, ground-right, enemy, exit, etc.); conserva PNG y recibo SHA-256 del mismo fotograma. Compara las capturas reales con la referencia de calidad; no certifiques por una lista JSON ni por una captura estática. No copies bandas sonoras, niveles ni personajes protegidos; crea recursos originales o usa los autorizados.

## Godot Game Studio: instalación y uso real obligatorios cuando corresponda

Kira debe abrir primero `.agents/skills/phoenix-game-studio/SKILL.md` y usar el router real `game-tools.mjs route`. Para juegos de acción, lucha o 3D de calidad de producción, el motor de autoría es **Godot**, también cuando el resultado se juega dentro del chat mediante un export Godot Web nativo. No basta con mencionar el motor ni publicar una imagen. Ejecuta realmente el flujo oficial para un proyecto nuevo:

```sh
node examples/game-studio/godot/bootstrap.mjs doctor
node examples/game-studio/godot/bootstrap.mjs setup --project "RUTA/NUEVO-JUEGO" --allow-install
```

`setup` instala Godot por un gestor autorizado solo si falta, verifica `--version`, crea escenas/scripts reales y ejecuta importación, prueba `tests/smoke.gd` y 120 fotogramas headless. Requiere permiso para instalar herramientas concedido por la misión; no se ejecuta al inicio de Phoenix. Con un proyecto existente el generador **no sobrescribe archivos**. Si la misión no autoriza software nuevo, ejecuta `doctor` y solicita autorización antes de usar `--allow-install`. Si la verificación devuelve bloqueo, no digas «Godot instalado y funcionando».

La demo nativa es un andamiaje técnico con animaciones procedurales, héroe y jefe de dos fases; no contiene arte ni audio de producción. Transforma los presets ilustrados de todos los actores, ataques, escenarios y efectos en `AnimatedSprite2D/AnimationPlayer`, escenas, colisiones y sonidos realmente utilizados; ejecuta el editor y prueba visual/sonoramente. Si Godot AI MCP está conectado, utiliza las herramientas verdaderas de Godot AI; si no, usa el CLI de Godot, sin fingir que hay MCP. Para juegos Godot dentro del chat, exporta el mismo proyecto a Web con Compatibility y monohilo, y publica el directorio con phoenix_game godot_export_dir. Usa godot_live_dir para el progreso visual real. No conviertas el juego en un HTML independiente.

## Kira: el manifiesto y el preflight van PRIMERO, nunca después del rechazo

Antes de generar o publicar un videojuego en el chat, **escribe el manifiesto JSON real** del juego según el género: `schemaVersion:1`, `title`, `genre`, `gameType`, `controls`, `level`, `audio` y las entidades realmente implementadas (protagonista, enemigos, jefes, animaciones, escenarios, armas, poderes, objetos y efectos cuando procedan). Usa como referencias de esquema `examples/game-studio/jungle-echo.manifest.json` y `lumen-circuit.manifest.json`, sin copiar personajes ni afirmar que algo existe si no está creado.

Solo en la ruta HTML ligera, en la **primera** llamada a la herramienta real `phoenix_game`, prefiere `file_path` del juego ya creado en el workspace y, cuando el manifiesto no está incrustado, pasa también `manifest_json` como cadena JSON independiente. `html` completo en línea sigue disponible solo como alternativa breve, no junto con `file_path`. El publicador incrusta automáticamente el bloque HTML requerido `<script id="phoenix-game-manifest" type="application/json">`, o corrige un bloque JSON válido que solo carecía del `id`. También valida controles, nivel y audio y no inventa activos. Si `html` ya lleva un manifiesto válido y coincide con `manifest_json`, lo conserva. Evita el ciclo «primer intento rechazado → descubro el manifiesto → segundo intento». Una validación estructural no prueba que el juego sea jugable o visualmente profesional.

## Producción completa del juego: no te detengas en el protagonista

Cuando el usuario pide un juego ilustrado (especialmente de disparos/aventura), el atlas del héroe es **solo una tarea de una producción conjunta**. Antes de crear el primer dibujo:

1. Define el reparto en el manifiesto real: héroe, cada tipo de enemigo, jefe y fases, aliados/NPC cuando correspondan; niveles y capas; armas/proyectiles, poderes/pickups, objetos interactivos, VFX y audio. Establece para cada tipo su id, papel jugable, estilo visual y estados.
2. Ejecuta `node examples/game-studio/plan-game-assets.mjs manifest.json plan.json` y trata **cada tarea pendiente** como trabajo real, no como evidencia de producción. Kira coordina arte/animación, mundo/comportamiento y audio/QA, con máximo tres colaboradores reales y sin duplicar encargos.
3. Produce recursos originales **para todas las familias**, no un solo spritesheet aislado: enemigos con poses de movimiento/ataque/daño/muerte; jefe con silueta distinta y frames de cada fase; armas y fogonazos, balas, habilidades, cofres/cajas, objetos, explosiones; capas de cielo, fondo y primer plano; música y efectos asociados a eventos.
4. Convierte los spritesheets a recursos reales del motor y vincúlalos al proyecto Godot, o embébelos en HTML offline únicamente si el router eligió esa ruta. El manifiesto de producción de un run-and-gun exige `art.enemies`, `art.bosses` y `phaseAnimations`, `art.backgrounds` para cada `level.layers[].id`, `art.weapons`, `art.projectiles`, `art.powers`, `art.props`, `art.effects`, además del `art.hero`. Cada entrada tiene `id`, `imageId`; los actores también `frameWidth`, `frameHeight` y `animations` válidas. **La imagen tiene que ser cargada y dibujada de verdad**. Los PNG de diseño no utilizados no cuentan.
5. Integra estados, hitboxes, IA, aparición y derrota de enemigos, transición real de fases del jefe, pickups y poderes, impactos, efectos, audio y parallax. Prueba con capturas del juego en distintos estados y compara escala, detalle y coherencia con el arte aprobado. No declares calidad de producción con geometría sustituta. Reintenta solo los fallos observados y documenta bloqueos.
6. Solo cuando la escena esté realmente integrada, ejecuta preflight y publica mediante `phoenix_game`. Su revisión estructural **no es prueba de juego completado**, que requiere controles, animaciones, audio y observación real en navegador.

Para juegos abstractos de tablero, carreras, estrategia y otros géneros, adapta el reparto y los activos a sus mecánicas; no inventes un jefe o una pistola innecesaria. Los assets pueden variar por género, pero nunca desaparecen silenciosamente elementos que el usuario solicitó. Si aún faltan recursos, usa `art.mode="prototype"` y explica el alcance; no lo llames juego terminado.

## Puerta obligatoria: el personaje diseñado debe ser el personaje jugable

Si el usuario enseña una ilustración o aprueba un diseño del protagonista, **esa misma identidad debe aparecer dentro del juego**. No uses un retrato bonito solo en la conversación mientras el juego dibuja cajas, líneas o un muñeco genérico. Antes de declarar acabado:

1. Guarda la ilustración/asset de referencia real y crea un sprite atlas original compatible, con transparencia real y poses distintas de caminar/correr/saltar/caer/apuntar/disparar/daño/muerte. Un retrato aislado NO equivale a una animación. Revisa visualmente cada frame, pasos alternados, proporciones, manos y armas.
2. En Godot, vincula los atlas originales a AnimatedSprite2D/AnimationPlayer o las mallas riggeadas a AnimationTree, con colisiones, enemigos, TileMapLayer/Parallax2D o terreno 3D y audio realmente usado. Solo en HTML ligero, incorpora el atlas y al menos un fondo ilustrado en el HTML offline; vincula `document.getElementById('hero-art')` y el fondo con llamadas efectivas a `ctx.drawImage(hero, ...)` y `ctx.drawImage(bg, ...)`. Espera `HTMLImageElement.decode()` o un evento `load` cuando proceda antes de usar píxeles para renderizar.
3. Solo para HTML ligero, en el manifiesto dentro de `<script id="phoenix-game-manifest" type="application/json">`, además de `schemaVersion`, `title`, `genre`, controles, nivel y audio, registra `art.mode: "production"`, `art.designReference`, `art.hero.imageId`, `frameWidth`, `frameHeight`, `animations` con **índices reales**, y `art.backgrounds` con cada imagen `imageId`. Las dimensiones deben corresponder al PNG real; `run` incluye mínimo cuatro frames distintos. `phoenix_game` rechaza imágenes enlazadas remotamente, atlases ausentes y los que no se dibujan realmente.
4. Solo para HTML ligero, usa las herramientas del repositorio: `node examples/game-studio/embed-game-assets.mjs input.html images.json con-assets.html` (PNG locales a data URI sin CDN), y `pnpm exec tsx examples/game-studio/prepare-game.ts con-assets.html manifest.json publicable.html` (inserción/validación del manifiesto). Si el origen ya lleva manifiesto, debe coincidir exactamente con el JSON externo, sin duplicarlo.
5. Ejecuta el resultado **de verdad** en navegador y captura fotogramas comparables, como mínimo quieto, corriendo, apuntando arriba/abajo, disparando, salto y enemigos, más vista de escenario. Compara con el arte de referencia del propio usuario; corrige incoherencias antes de terminar. Prueba sonido tras gesto y revisa consola. Una validación de PNG/JSON no sustituye esta puerta visual.

Cuando aún falte el atlas o el escenario, declara conscientemente `art.mode: "prototype"`; el publicador y el visor lo marcarán como **arte provisional**, no como un juego final impecable. No simules `art.mode: "production"` ni inventes imágenes, hashes o evidencias. Si no puedes convertir el arte aprobado a sprites animados, informa del bloqueo real en lugar de sustituirlo por primitivas. Para juegos abstractos (puzles y tablero) no impongas un protagonista artificial. Kira debe abrir la habilidad y estos contratos ANTES del primer intento de publicación, no aprenderlos mediante errores repetidos.

## Decidir antes de construir

Inspecciona el proyecto y conserva su motor. Registra un breve `GAME_PLAN.md`: género y bucle jugable; plataforma y formato de entrega; motor y versión; dirección artística; controles de teclado/mando/táctil; contenido y criterios de aceptación; presupuesto de rendimiento; herramientas disponibles; prueba técnica, visual y de juego; instrucciones de ejecución.

Para «tipo Game Boy/NES/SNES/Sega/PlayStation» conserva la identidad visual de la generación pedida: NES 8-bit; SNES y Sega Genesis 16-bit con direcciones diferenciadas; PlayStation 1 low-poly, PlayStation 2 3D clásico y PlayStation 5 3D cinematográfico. Moderniza únicamente si se solicita un remaster o estilo moderno explícito. Solo crea ROM o imagen de disco cuando se solicite hardware/emulador real. No declares una web como ROM. Si un requisito esencial falta, pregunta por él mientras avanzas en lo independiente.

| Pedido | Ruta inicial si no existe motor |
|---|---|
| Arcade/puzzle pequeño de navegador | HTML/CSS + Canvas y JavaScript; Phaser si la complejidad justifica esa dependencia |
| Plataforma, RPG, aventura 2D | Godot 4; tiles/sprites y animaciones cuando corresponda |
| PS1 moderno, low-poly, 3D o mundo abierto original | Godot 4 3D + Blender; una sección jugable completa antes de ampliar contenido |
| Web 3D | Three.js/Babylon.js o exportación web de Godot según límites y controles |
| Unity/Unreal existentes o pedidos explícitamente | Motor solicitado, comandos/editor y documentación de la versión instalada |
| Hardware retro real | SDK nativo de la plataforma; compilación y emulación independientes |

## Preparar herramientas

Lee el recurso correspondiente antes de ejecutar comandos: [navegador](references/browser-games.md), [Godot/Blender](references/godot-games.md), [ROM y PlayStation real](references/native-retro.md).

Ejecuta `node <base-de-esta-habilidad>/scripts/game-tools.mjs doctor --target web` o el target necesario: `godot`, `blender`, `gameboy`, `nes`, `snes`, `genesis`, `sms`, `ps1`. Salida JSON: 0 listo para los requisitos comprobados, 1 no listo, 2 comando inválido/error. Un compilador detectado no demuestra que el SDK completo, emulador o exportación estén listos.

`plan --target godot|blender` muestra una instalación sin ejecutarla. `install --target godot|blender` instala solo ese motor gratuito mediante winget/Homebrew/Flatpak, dentro de la autorización del trabajo. Requiere un gestor disponible y su fuente configurada; mantiene su verificación de paquetes. Repite doctor y prueba el motor. Las rutas configuradas `PHOENIX_GODOT_BIN` y `PHOENIX_BLENDER_BIN` prevalecen sobre autodetección. No instales todos los motores ni arranques editores al iniciar Phoenix.

MCP es opcional: usa conectores ya configurados o herramientas de archivos, shell, navegador, visión y comandos locales. Descubre una capacidad necesaria con `connector_list`/`connector_discover`; valida su origen y la autorización antes de instalarla. La ausencia de MCP no bloquea un juego ejecutable.

## Regla obligatoria de reutilización y uso real de assets

Antes de generar sprites, escenarios, spritesheets, música o efectos, inspecciona los archivos existentes y conserva un inventario `assets.json` con `images`/`audio` y pares `id`/`path`. Ejecuta `node examples/game-studio/plan-game-assets.mjs manifest.json plan.json assets.json`. El plan verifica bytes locales: `reusable-needs-integration` evita regenerar el archivo, pero NO acredita que aparezca en la partida. Revisa `existingAssets.unbound` e `invalid`, vincula cada recurso al elemento real en `art` y al runtime y corrige IDs sin generar sustitutos.

Genera recursos en incrementos pequeños: antes de crear cada nuevo lote, conecta lo ya creado al animador/dibujo/sonido, arranca el juego y prueba el comportamiento. Ejecuta `embed-game-assets.mjs` y luego `prepare-game.ts`: el empaquetador rechaza imágenes y audio sin una ruta de consumo detectable. El preflight es estructural; valida visualmente movimiento, enemigos, jefe, capas parallax y sonidos reales en el navegador/engine. No sigas generando si los recursos existentes sirven. Detente una vez superada la aceptación sin nuevas rondas de auditoría.

## Construcción y revisión

Kira coordina trabajo real y verifica resultados; delega piezas independientes con criterios y límites claros, y reutiliza evidencia y assets válidos. El modelo/imagen/conector disponible determina la capacidad real. Mantén el layout de Phoenix.

La dirección artística determina la producción: en arcade/tablero abstracto, geometría, CSS y Canvas deliberados y pulidos pueden ser finales. Para actores/entornos representacionales, carga [producción de arte](references/production-art.md); usa raster/modelos/animación adecuados, visión y procedencia. No conviertas colisiones o placeholders en personajes finales.

Implementa el bucle, estados, controles, pausa/reinicio, progreso/guardado, sonido y accesibilidad que correspondan al género. Divide una petición grande en entregables completos, conserva el objetivo completo y continúa hasta cumplirlo; no llames «GTA completo/AAA» a una escena o una sección jugable.

Cierra con tres pruebas separadas: build/importación/tests; captura actual inspeccionada; partida ejecutada que pruebe los criterios, controles, transiciones y fallos. Comprueba consola/logs, rendimiento material y guardado tras recarga/reinicio. Prueba desktop y móvil si ambos son targets. Corrige y repite solo lo invalidado.

Entrega fuentes, versión y comandos reproducibles, ejecutable/ROM/web solicitado, controles y evidencia verificable. Un screenshot no prueba gameplay; un build no prueba acabado; una puntuación interna no prueba calidad. Informa exactamente lo no probado o bloqueado.
