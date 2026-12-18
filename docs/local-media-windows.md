# Media local en Windows
La actualización estable trae el reproductor nativo; **no descarga modelos al arrancar**. Ajustes → Modelos → Video e imágenes locales ofrece instalar los archivos que faltan solo en despliegues habilitados. El máximo del perfil para una instalación limpia es 57,1 GB, más espacio para extraer el runtime. Las descargas se reanudan y se publican solo después de comprobar tamaño y SHA-256. Los pesos existentes se reutilizan cuando coinciden, sin modificar controladores ni el PATH global.

El perfil validado requiere una RTX 3060 de 12 GB y deja la GPU al modelo de imagen y al de video sucesivamente. MiniMax H3 genera un clip de aproximadamente cinco segundos a 480p con audio. El costo de la primera verificación por hash y la duración del render son visibles en la actividad del chat. La actualización no incluye los pesos ni redistribuye los binarios.

Los administradores únicamente deben habilitar `PHOENIX_MEDIA_INSTALL_COUNTRY` en despliegues autorizados. Es el país de esa instalación de PHOENIX (ISO 3166-1 alfa-2), **no** el idioma del navegador ni un parámetro del modelo. El instalador está deshabilitado por defecto, rechaza territorios excluidos y exige aceptar los términos en Ajustes. La configuración territorial no sustituye los demás requisitos de la [licencia de MiniMax H3](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE) ni los [términos del modelo de imagen](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF).

## Antes de publicar
- Validar una instalación limpia y una actualización con archivos existentes.
- Validar reanudación, errores de integridad, territorios excluidos y ausencia de descargas al actualizar.
- Verificar reproducción, cancelación y devolución de la GPU en Windows.
- No habilitar una distribución pública por defecto. Revisar los requisitos de uso y las salvaguardas de cada modelo para el despliegue concreto.
