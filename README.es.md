<p align="center"><img src="apps/web/public/phoenix-emblem.png" alt="PHOENIX" width="180"></p>

# PHOENIX AI Harness

[English](README.md) | Español | [中文](README.zh.md)

**Un espacio de IA de código abierto. Una experiencia, múltiples modelos.**

PHOENIX es un espacio de trabajo de agentes de IA de propósito general, orientado a la ejecución local, creado y liderado por el **Dr. Arisnachy Gómez Díaz** desde República Dominicana. Kira integra conversación, herramientas, modelos, especialistas y artefactos de trabajo en un mismo entorno. Elige el motor adecuado sin reconstruir tu flujo de trabajo alrededor de un proveedor.

**Tus modelos. Tu espacio. Tu IA.**

[![License: MIT](https://img.shields.io/badge/License-MIT-amber.svg)](LICENSE) [![GitHub stars](https://img.shields.io/github/stars/arisnachy/phoenix-harnes?style=flat)](https://github.com/arisnachy/phoenix-harnes/stargazers) [![GitHub release](https://img.shields.io/github/v/release/arisnachy/phoenix-harnes)](https://github.com/arisnachy/phoenix-harnes/releases) [![GitHub downloads](https://img.shields.io/github/downloads/arisnachy/phoenix-harnes/total)](https://github.com/arisnachy/phoenix-harnes/releases)

[Empezar](#run) · [Versiones Windows](https://github.com/arisnachy/phoenix-harnes/releases) · [Comunidad](https://github.com/arisnachy/phoenix-harnes/discussions) · [Reportar problemas](https://github.com/arisnachy/phoenix-harnes/issues)

[![Descargar PHOENIX para Windows](https://img.shields.io/badge/PHOENIX-Windows%20Download-B58B35?style=for-the-badge&logo=github)](https://github.com/arisnachy/phoenix-harnes/releases/latest)

**[Descargar PHOENIX para Windows](https://github.com/arisnachy/phoenix-harnes/releases/latest)** · [Sitio oficial](https://arisnachy.github.io/phoenix-harnes/) · [Revisar script de instalación](https://github.com/arisnachy/phoenix-harnes/blob/main/install-phoenix.ps1)

Consulta la última versión publicada y sus notas antes de instalar. Para instalar desde el código fuente, consulta la sección Run. El software es gratuito bajo MIT; los servicios de modelos opcionales pueden tener costos. La firma de código de Windows sigue pendiente.

**¿Te resulta útil PHOENIX?** [Dale una estrella en GitHub](https://github.com/arisnachy/phoenix-harnes) para seguir su desarrollo y ayudar a otros usuarios a descubrirlo. [Comparte tus comentarios o reporta problemas](https://github.com/arisnachy/phoenix-harnes/issues) después de probarlo.

## Qué puedes hacer

| Capacidad | Qué ofrece PHOENIX |
| --- | --- |
| Kira y Living Team | Identidad persistente, colaboración con especialistas, actividad visible, respuestas y delegaciones en sesiones compatibles. |
| Libertad de modelos | Proveedores compatibles, credenciales API, conexión oficial ChatGPT/Codex cuando esté disponible, Ollama e inferencia local administrada. |
| Espacio adaptativo | Interfaz conversacional con superficies contextuales, MiniBrowser, formularios y vistas de artefactos; distribución y sincronización en evolución. |
| Documentos y datos | Trabajo con archivos, hojas de cálculo, datos estructurados, informes y artefactos generados; la compatibilidad varía por formato y editor. |
| Investigación y análisis | Descubrimiento de fuentes por dominio, investigación con citas, análisis de datos e informes; verificar fuentes y datos en vivo. |
| Desarrollo de software | Inspección de repositorios, edición de código, terminal, herramientas, pruebas y flujos Git compatibles bajo permisos configurados. |
| Memoria y continuidad | Historial persistente de sesiones, contexto y mecanismos de recuperación según el runtime instalado. |
| Healthia | Entorno clínico en desarrollo por etapas: expedientes, formularios de consulta y documentación; requiere revisión profesional. |
| Inteligencia deportiva | Investigación de datos deportivos y verificación de fuentes; cobertura y disponibilidad en vivo variables. |
| Evolución e inteligencia adaptativa | Evaluación, recuperación, selección de especialistas y experimentos de mejora acotada; sin afirmar autoentrenamiento autónomo ni rendimiento garantizado. |

## Cómo funciona PHOENIX

```mermaid
flowchart TD
    U["Usuario"] --> K["Kira · coordinadora"]
    K --> M["Modelos"]
    K --> S["Especialistas"]
    K --> T["Herramientas y permisos"]
    K <--> W["Espacio adaptativo"]
    K <--> H["Historial de sesiones"]
    M --> L["Modelos locales"]
    M --> C["Proveedores en nube"]
    T --> R["Investigación"]
    T --> D["Código y automatización"]
    T --> F["Documentos y datos"]
    T --> P["Módulos clínicos y deportivos"]
    W --> A["Artefactos y resultados"]
    classDef core fill:#3c2a19,color:#fff,stroke:#f0a649,stroke-width:2px
    class K core
```

## De una solicitud a un resultado

```mermaid
flowchart LR
    A["Solicitud"] --> B["Planificar y elegir"] --> C["Ejecutar"] --> D{"Verificar"} --> E["Entregar"]
    D --> F["Recuperar o ajustar"] --> B
```

## Estado del desarrollo

PHOENIX está en desarrollo activo. Los diagramas representan su arquitectura de producto, no capturas de pantalla ni certificaciones. Se incluyen componentes disponibles e integraciones en evolución; cada flujo depende de la versión, proveedor, hardware, permisos y pruebas. Healthia no se presenta como dispositivo médico certificado y el análisis deportivo no garantiza resultados. Consulta documentación y notas de versión para conocer las limitaciones.

### Documentación técnica

[Kira Teams](packages/client/ui-kira-teams/README.md) · [Contextual UI](docs/product/PHOENIX_UNIVERSAL_CONTEXTUAL_UI.md) · [Universal Intelligence](docs/phoenix-universal-intelligence-3.0.md) · [Healthia](docs/healthia-chat-first-intake-architecture.md) · [Research Studio](docs/phoenix-research-studio-2.1.md) · [Sports](docs/sports/SPORTS_SOURCE_VERIFICATION.md) · [Evolution](docs/evolution/PHOENIX_EVOLUTION_V16.md)

## Run

### Windows desde cero (recomendado)

**¿Computadora nueva? Comienza aquí.** No necesitas saber programar ni tener Git, Node.js, pnpm o una clave API para empezar. Abre Inicio, busca PowerShell y ábrelo normalmente. Necesitas Internet, PowerShell 5.1 o superior y el Instalador de aplicaciones de Windows (`winget`) si faltan dependencias. Revisa el [script oficial](https://github.com/arisnachy/phoenix-harnes/blob/main/install-phoenix.ps1) y ejecútalo solo si confías en su procedencia. Acepta las solicitudes de instalación.

```powershell
irm https://raw.githubusercontent.com/arisnachy/phoenix-harnes/main/install-phoenix.ps1 | iex
```

El instalador instala Git y Node.js si faltan, actualiza PATH, compila la versión estable promovida e inicia PHOENIX. La ruta predeterminada es `%LOCALAPPDATA%\Programs\PHOENIX`, independientemente del directorio actual. Nunca clones en `C:\Windows\System32` ni en `Program Files`. Mantén PowerShell abierto durante la primera compilación. Si es necesario, busca **Phoenix** en Inicio. Si falta `winget`, instala o actualiza [App Installer](https://apps.microsoft.com/detail/9nblggh4nns1) y vuelve a abrir PowerShell. Si Node.js es demasiado antiguo, actualiza Node.js LTS a 22.19 como mínimo. Si no se reconoce un comando recién instalado, cierra todas las terminales y vuelve a abrir PowerShell o actualiza PATH como se muestra abajo. Detente ante el primer error; no borres instalaciones existentes ni datos del usuario. Tras iniciar, selecciona un modelo disponible en **Settings → Models**; los requisitos de hardware y credenciales varían.

Consulta [las versiones publicadas](https://github.com/arisnachy/phoenix-harnes/releases) y sus notas y estado de firma antes de instalar una descarga.

**¿Ya descargaste PHOENIX?** Abre PowerShell en el repositorio y ejecuta `.\phoenix-windows.cmd`. El lanzador comprueba Git, Node.js compatible y npm, actualiza PATH, instala dependencias faltantes mediante winget y prepara las dependencias fijadas. No necesitas pnpm global. Tras la instalación, haz doble clic en **Phoenix** en el escritorio: abrirá PowerShell de forma visible e iniciará la aplicación. También aparece en Inicio. Si falla una dependencia, revisa el primer error y vuelve a intentar; no clones otra vez. Node.js debe cumplir el requisito del repositorio: 22.19 o superior dentro de la serie 22, o 24 y superior.

### Primer inicio y errores frecuentes de Windows

Una vez instalado, haz doble clic en **Phoenix** en el escritorio o búscalo en Inicio. Si ya descargaste el código, abre PowerShell en esa carpeta y ejecuta `.\phoenix-windows.cmd`, no `pnpm phoenix`. El lanzador comprueba los requisitos y usa los archivos `.cmd` de Windows en lugar de los scripts `.ps1` de PowerShell.

| Si aparece este mensaje | Qué hacer |
| --- | --- |
| No se reconoce `git`, `node` o `npm` | Vuelve a ejecutar el instalador oficial o el lanzador; comprueban las herramientas instaladas y actualizan PATH. |
| No se puede cargar `pnpm.ps1` / `PSSecurityException` | Usa `.\phoenix-windows.cmd`. Para comandos manuales de desarrollo, usa `pnpm.cmd` o `npm.cmd` si están instalados. No cambies la política de ejecución del sistema o de tu usuario. |
| Falta `corepack.cmd` | El lanzador y el actualizador corregido utilizan la alternativa fijada mediante npm. Reintenta el lanzador; no necesitas instalar pnpm globalmente. |
| Ollama no responde en el puerto 11434 | En el gestor de modelos locales actualizado, selecciona el modelo y pulsa Instalar o Reintentar. En Windows prepara Ollama cuando se necesita y verifica la conexión antes de descargar. |
| La instalación no termina | Revisa el primer error, acepta las solicitudes necesarias de Windows y vuelve a intentar. No borres el repositorio ni los datos personales. |

El instalador ejecuta su propio script en un proceso de PowerShell con alcance temporal; no modifica permanentemente la política de ejecución. La instalación inicial y las descargas de modelos requieren Internet. La inferencia local puede funcionar sin conexión después de descargar el modelo.

### Instalación manual desde código fuente (opcional, para desarrolladores)

Instala las dependencias que falten en PowerShell. Actualiza Node.js si es anterior a 22.19.

```powershell
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    winget install --id Git.Git -e --accept-package-agreements --accept-source-agreements
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
}
```

Actualiza PATH o vuelve a abrir PowerShell. Verifica ambas versiones antes de continuar; Node.js debe ser 22.19 o superior.

```powershell
$env:Path = [Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [Environment]::GetEnvironmentVariable("Path","User")
git --version
node --version
```

Clona dentro de tu perfil de usuario. Si el destino existe, revísalo sin borrarlo. Usa stable para el código estable; los desarrolladores pueden seleccionar main explícitamente.

```powershell
Set-Location $env:USERPROFILE
git clone --branch stable https://github.com/arisnachy/phoenix-harnes.git
if ($LASTEXITCODE -eq 0) {
    Set-Location phoenix-harnes
    .\phoenix-windows.cmd
}
```

Si falla la clonación, no ejecutes el lanzador. Si Git o Node.js siguen sin aparecer, usa los instaladores oficiales de [Git](https://git-scm.com/download/win) o [Node.js](https://nodejs.org/en/download). El lanzador usa Corepack o su alternativa fijada mediante npm; no requiere pnpm global.

Configura tus modelos en Settings → Models. Las credenciales API y el acceso oficial ChatGPT/Codex son rutas distintas. Las actualizaciones siguen el canal estable y sus controles de compilación. Consulta [la guía de Windows](docs/phoenix-windows.md) y [actualización estable](docs/evolution/PHOENIX_AUTO_UPDATE.md).

## Comunidad y desarrollo

[Contribuir](CONTRIBUTING.md) · [Arquitectura](docs/architecture.md) · [Guía de desarrollo](docs/development.md).

## Licencia y atribución de terceros

PHOENIX es la identidad del producto. Los avisos de derechos de autor existentes, incluidos los del código heredado y los componentes incorporados, se conservan en [LICENSE](LICENSE), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) y [vendor/README.md](vendor/README.md). No se reclama autoría de código de terceros.
