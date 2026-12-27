import { h3LibraryContext,readH3LibraryFile } from './local-h3-reference-library.ts'
import { classifyLocalMedicalIntent,localExpertAttachmentHints,type GenerateOptions } from '@phoenix-ai/dsh-llm'
import { H3_OFFICIAL_SKILL_COMMIT,readOfficialH3PromptSkill,type OfficialH3Mode,type OfficialH3SkillResult } from './local-h3-official-skill.ts'

export const qwenName = 'Qwen-Image-2.1-Turbo Q5_K_S'
export const hybridName = 'MiniMax H3 híbrido FL2VA/Ref2VA INT8'
export const baseName = 'MiniMax H3 FL2VA INT8'
const singularityName = 'MiniMax H3 SingularityV3 TurboFusion 8'
export const originalH3Name = 'MiniMax H3 Ref2VA original INT8 + AnyFlow2'

const videoWords = new RegExp(
  String.raw`\b(?:videos?|clips?|cortos?|cortometrajes?|peliculas?|series?|episodios?|capitulos?|anime|`
  + String.raw`movies?|films?|episodes?|shorts?|animation|openings?|endings?|intros?|outros?|trailers?|(?:toma|take) (?:continua|continuous))\b`, 'u',
)
const videoInquiry = new RegExp(
  String.raw`^\s*[¿?]?(?:(?:quiero|quisiera)\s+saber|como (?:se )?(?:genera|hace|crea)|`
  + String.raw`que modelo|cuanto tarda|which model|how (?:do|does|to))\b`, 'u',
)
const videoAction = new RegExp(
  String.raw`\b(?:haz(?:me)?|hagas|crea(?:me)?|genera(?:me)?|renderiza|produce|monta|continua|reanuda(?:lo)?|retoma|rehaz|rehacer|corrige|arregla|repara|regenera|vuelve a (?:generar|hacer|renderizar)|`
  + String.raw`quiero un[ao]?|quisiera un[ao]?|(?:puedes|podrias|vamos a) (?:hacer|crear|generar)|`
  + String.raw`make|create|generate|render|produce|resume)\b`, 'u',
)

/** Applied both to the native tool schema and only actual video-production turns. */
export const localH3PreflightGuide = [
  'Regla para todo video con varias tomas: conserva la ficha de personajes, mano y estado de objetos, vestuario, luz y estilo. '
    + 'Fija el modelo, perfil, resolución, FPS y configuración de toda la escena. '
    + 'La continuidad directa usa el contexto audiovisual latente aceptado; 22 o 39 fotogramas solo según perfil calificado, '
    + 'y nunca un solo fotograma como sustituto de la fase de movimiento.',
  'En el montaje parte siempre de los clips originales aprobados; no corrijas sobre un video ya corregido. '
    + 'El acabado automático mide color, brillo y nitidez del fondo y verifica el resultado real, sin ocultar cambios de pose, '
    + 'manos, objetos, cara ni movimiento de cámara. Si un empalme requiere revisión, no entregues como aprobado: '
    + 'conserva tomas y evidencia, corrige solo el segmento afectado con el presupuesto de reintentos del Host. '
    + 'Conserva los cortes y cambios de iluminación deliberados; reserva el solape a la continuidad validada.',
  // Independently expressed local guidance informed by the official H3 skill,
  // teskor-hub/minimax-h3-skill and seraphinawolfe/minimax-h3-creative-agent-skill.
  'Ejecuta todo sin API ni servicios de pago. Para un corto, crea un plan breve en una pasada: usa el validador en CPU para comprobar el reloj y las referencias; '
    + 'llama al generador en cuanto sea válido. No hagas largas explicaciones ni consultes el catálogo repetidamente; no repitas una llamada que ya agotó sus reintentos.',
  'Asigna una identidad estable por personaje, con vistas individuales de buena resolución; no uses la hoja de contacto como referencia primaria. '
    + 'Una foto adicional de esa misma identidad no es otro personaje. Conserva cara, cabello y vestuario; no heredes postura, picaportes ni objetos de un retrato de identidad. '
    + 'Una referencia de composición solo fija el estado del nuevo plano; una referencia de movimiento conserva el tiempo y el audio tiene una función explícita. '
    + 'Incluye solo recursos que el Host realmente puede conectar.',
  'Mantén cámara, acción y efectos puntuales en la descripción temporal de su propia toma. La descripción técnica puede ir en inglés, '
    + 'pero reproduce cada diálogo en el idioma y las palabras solicitadas. El idioma explícito prevalece sobre el idioma configurado; si no existe ninguno, usa el de la solicitud. Para español, acento latinoamericano natural por defecto, con la región específica solo si corresponde a la identidad canónica o petición expresa. No cambies el idioma de otras producciones. Conserva ambiente y música como campos separados, incluso al pedir silencio o ausencia de música.',
  'Tras generar, inspecciona el MP4 real mediante video_media_inspect si está admitido. Usa la ruta exacta registrada; compara fotogramas y audio con guion, identidades, continuidad y cierre. Un recibo de render no prueba el contenido audiovisual. Si falta evidencia, explica cuál, sin afirmar éxito ni repetir la generación a ciegas.',
  'En ficción, da al personaje un objetivo, un obstáculo y una decisión que cambie algo. Abre con una pregunta visual y paga la expectativa con una consecuencia. '
    + 'Por toma conecta detonante, mirada o gesto y reacción. Escribe diálogo con subtexto, sin narrar lo visible. Mantén el timbre de speakerVoices y modula intención, ritmo y respiración con [delivery: ...] de hasta 140 caracteres, sin palabras del diálogo. '
    + 'Sitúa [speaker: Nombre] justo antes de hablar. Reserva tiempo para escuchar, hablar y reaccionar; reparte las acciones si compiten por ese tiempo. '
    + 'Elige un encuadre y un movimiento motivado por toma, con inicio y destino. Establece geografía, conserva eje y mirada, corta sobre acción y deja respirar la reacción. Un plano fijo también es válido. '
    + 'Mantén un mismo motivo instrumental cuando proceda, por debajo de la voz; sincroniza efectos con su fuente y deja espacio para el silencio.',
  'ANTES DE LA PRIMERA GENERACIÓN: prepara una línea temporal completa por toma con inicio, desarrollo y final; '
    + 'distribuye los acontecimientos y la duración real. No lances un render para averiguar qué ocurrirá después.',
  'Por cada toma define el estado inicial y estado final de cada actor y objeto: identidad, vestuario, '
    + 'posición, orientación, lado de pantalla, '
    + 'trayectoria, postura, entradas/salidas, ubicación, geometría y cambios de props; fija hora, iluminación, estilo y voz.',
  'La referencia imagePrompt muestra el primer fotograma y solo elementos presentes entonces, sin adelantar el remate, '
    + 'personajes que todavía no entran, objetos aún ausentes ni transformaciones de tomas posteriores.',
  'En un multishot usa visualStyle para invariantes globales de medio visual, paleta y técnica (normalmente 240, máximo 800 caracteres); describe identidad y estado en cada toma. '
    + 'videoPrompt puede omitirse; no metas la sinopsis de acciones futuras. '
    + 'Describe en scenes la acción y cámara específica de cada toma, con movimientos y tiempos compatibles con su duración.',
  'Mantén las reglas del mundo y reserva los eventos futuros: revela cada acción, cambio, aparición o sorpresa '
    + 'solo en la toma donde ocurren. '
    + 'Si un acontecimiento tiene preparación, acción y reacción, conserva el estado y no repitas el acontecimiento en la reacción.',
  'El ambiente continuo de nativeAudio.soundscape es el fondo físico común, no una lista de todos los sucesos. '
    + 'Coloca cada efecto sonoro puntual en scenes en el instante de su causa; guarda diálogos literales únicamente en dialogue. '
    + 'No adelantes ni repitas sonidos, voces, música o reacciones destinados a otra toma.',
  'Antes de cada corte establece mapa espacial y estado de salida/entrada: puerta concreta, sala, lado, escalera, altura y ruta del personaje. '
    + 'No teletransportes de exterior a interior ni cambies la escalera o geometría; muestra el paso físico o marca una elipsis motivada. '
    + 'Si hay un cambio de lugar, termina una acción antes de iniciar la siguiente y conserva las referencias del escenario. '
    + 'El orden de marcas de corte es [cut] [cast: nombres] [anchor: estado inicial]. Mantén una frase breve, natural y pronunciable por toma.',
  'Para el Director NG de tomas de cuatro segundos (incluidos los perfiles calificados de 16 s y el ensayo standalone exacto de 24 s con seis tomas solicitadas y ensayo explícito de 60 s con quince tomas), escribe en cada scene [state-in: estado fisico completo] y [state-out: estado fisico completo] de actores, extras, objetos, contacto de manos, apoyo corporal, mirada, ropa, lugar y ambiente. '
    + 'Copia state-out literalmente como state-in de la toma siguiente para continuidad y corte de camara. Describe en la accion como alcanza de verdad el estado final. '
    + 'No avances a la pose final si aun falta una accion; el siguiente plano debe mostrar esa accion. Solo [scene change] con [transition: elipsis narrativa o traslado motivado] permite estados distintos. '
    + 'Cada estado admite 4 a 1000 caracteres; apunta a 250-450 (60 s: 100-180, usa biblia común y estados concisos) y evita repetir identidad completa ya descrita. Cada escena completa admite hasta 2000 caracteres; conserva posiciones, apoyos, objetos, acciones y extras. Usa [cut] [cast: ...] [anchor: ...] en ese orden, luego accion clara y solo las etiquetas de direccion admitidas. Los estados son metadatos de direccion, nunca palabras que hablan los personajes.',
  'Compara el final de cada toma con el inicio de la siguiente: dirección del movimiento, posición física, puerta de entrada/salida, '
    + 'props, mirada, cámara, tono, ritmo y audio. Elige continuidad física o corte deliberado que sigue la misma acción '
    + 'desde otro ángulo; '
    + 'no reinicies la acción en el corte. Marca [cut] si hay un contraplano, cambio de cámara independiente, desplazamiento de escena, elipsis o cambio intencional de luz. Una conversación necesita la frase literal por cada hablante, incluso si el usuario no ha escrito las palabras.',
  'Al usar el director local con [cut], añade [cast: nombres visibles] en TODAS las tomas (none si no hay personajes principales; máximo dos sujetos de referencia). '
    + 'Cada [cut] empieza también con [anchor: composición inmóvil del fotograma inicial de ese plano, estado real de personajes y objetos]. '
    + 'La primera toma usa imagePrompt. Se reutilizan las referencias de quienes reaparecen: NG acepta hasta dos identidades visibles; legado Niko solo una por plano nuevo. '
    + 'No pongas acciones futuras ni personajes ausentes en anchor; después de las marcas, escribe la acción y cámara de esa toma.',
  'Antes de generar, compara visualStyle e imagePrompt con el estilo de cada actorAsset. Si hay conflicto explícito con el encargo, solicita otra referencia compatible. '
    + 'Si el verificador indica style en la primera referencia, corrige una vez solo visualStyle e imagePrompt, conserva los demás campos. '
    + 'Para cada objeto relevante fija cantidad, origen y destino. Muestra contacto, traslado y apoyo antes de soltarlo; enlaza la salida real con la entrada siguiente. '
    + 'Distingue el objeto completo del componente manipulado, identifica punto de contacto y soporte. Cada herramienta debe corresponder a su escala y fuerza. Respeta gravedad y trayectoria. Conserva forma, volumen y piezas, sin deformaciones espontáneas al caer o tocar otro objeto; solo cambios físicos motivados. '
    + 'Para cada objeto crítico usa [prop: nombre | estado físico, soporte, geometría, componente y cambio previsto] antes de la acción; usa el mismo nombre entre tomas y no inventes referencias ni piezas ocultas. '
    + 'Coreografía la acción por segundos: contacto, agarre, desplazamiento, liberación y estado final dentro de la duración útil. Una cámara tiene trayectoria, velocidad y encuadre final explícitos; no incluyas cortes o movimientos incompatibles. '
    + 'El diálogo solo contiene palabras literales en el idioma acordado. Dirección, timbre y ambiente van fuera del texto hablado.',
  'Planifica también los extras ambientales que llenan el espacio: asigna descriptores visuales estables, posición física, actividad, trayectoria, ritmo, destino, '
    + 'mirada cuando corresponda y entradas/salidas. No son sujetos de referencia ni hablantes; descríbelos en scenes y anchor si son visibles. '
    + 'Conserva su número y acciones dentro del mismo espacio salvo desplazamiento motivado, oclusión o cambio de encuadre. '
    + 'No congeles a quien camina ni reinicies a quien come; una trayectoria continúa desde su posición real de salida. No inventes voces ni personas.',
  'Cada toma sigue tres estados: anterior aprobado (estado real de salida), presente (una acción principal, cámara simple y un hablante), '
    + 'futuro planeado (postura, orientación, manos/objetos y sonido exactos de salida). Mantén los secundarios anclados, '
    + 'callados con labios cerrados si no hablan; registra también los personajes fuera de cuadro. Respeta la línea de 180 grados '
    + 'en el mismo espacio, posiciones físicas y miradas; un nuevo encuadre no cambia la geometría del mundo. '
    + 'En español calcula aproximadamente 2–2,5 palabras por segundo útil y deja margen al final. La salida planificada nunca sustituye la evidencia real aprobada.',
  'Si piden un video de ocho segundos en dos cortes de cuatro segundos, el director local permite dos bases independientes '
    + 'de cuatro segundos útiles, [cut] en la segunda; completa cada acción y frase antes del segundo cuatro. No uses una prolongación latente para esta modalidad.',
  'Un corte base vuelve a abrir 158 fotogramas; una continuidad conserva 136. No recortes un predecesor del latente. '
    + 'Distribuye el tiempo en finales de planos independientes con margen de voz y pose final, no aceleres o inventes fotogramas.',
  'Lista de control final antes de usar la herramienta: confirma duración exacta del usuario, cantidad de tomas y segundos útiles; '
    + 'cada escena con diálogo tiene una sola etiqueta [speaker: Nombre] que coincide con el cast y speakerVoices; las escenas sin diálogo no llevan esa etiqueta. '
    + 'Para diálogo nuevo, escribe lo que el personaje intenta conseguir u ocultar ante su interlocutor. Usa su vocabulario, una reacción y subtexto en lugar de nombrar la emoción. '
    + 'Con actorVoiceGuide añade en scenes una sola [delivery: breath catches, then a softer relieved finish] por frase, adaptada al arco, ritmo y respiración del personaje. Mantén speakerVoices estable y dialogue solo literal. Conserva intactos los planes ya aprobados. '
    + 'El primer fotograma de cada corte empieza en la posición alcanzada, no reinicia la acción del anterior. Revisa también extras, puertas, objetos y dirección de cámara. '
    + 'Si la revisión de una toma conservada no confirma el audio, inspecciona el MP4 exacto. Si el inspector vincula SHA y ventana completa y oye palabras distintas, ejecuta una sola reparación localizada standaloneRepair de la toma no aprobada; no pidas otra autorización. Conserva diálogo literal, voz, referencias y tomas aprobadas. '
    + 'Una consulta de estado no es una nueva producción. Si hay una referencia conservada, recupera el plan admitido y no uses los valores predeterminados.',
  'Corrige contradicciones antes de llamar a local_video_generation: revisa quién está dónde, qué sabe y qué está haciendo, '
    + 'qué existe en cada instante, qué se oye y quién habla. Ajusta encuadres y reparto de tiempos sin cambiar la intención del usuario. '
    + 'Si la historia requiere un golpe de efecto, deja que los planos preparatorios lo ganen sin revelarlo antes.',
] as const

const localDirectorGuide = [
  'DIRECTOR LOCAL: entiende el pedido normal; no le pidas JSON. Prepara guion y beats antes de cámaras: una acción concreta por toma.',
  ...localH3PreflightGuide,
  'Resuelve incidencias dentro del encargo sin preguntar qué hacer: recupera el plan por recibo, inspecciona el archivo conservado y corrige solo el defecto comprobado. '
    + 'No pidas rutas que ya consten en los recibos. Si falta una decisión estética elige la opción coherente con el guion y continúa. '
    + 'Ante incertidumbre conserva el candidato, sin declararlo aprobado. Respeta las autorizaciones y no repitas una llamada sin evidencia nueva.',
  'Continuidad: registra entrada/salida, dirección, poses, personajes, objetos, puertas, estilo e iluminación. '
    + 'Para objetos críticos usa ficha/recorte real: fija geometría, posición, estado y cambios previstos en el tiempo. '
    + 'Un corte de cámara no reinicia el mundo; marca el cambio de escena o elipsis deliberados.',
  'Reusa referencias reales aprobadas: plano de grupo/escenario y retrato del hablante si el Host admite ambos. '
    + 'No reemplaces por texto ni inventes acceso. Usa una frase literal en dialogue por toma y [speaker: Nombre] en scenes sin duplicar texto.',
  'Antes de renderizar, mide el tiempo útil de cada toma: deja margen para entrar al diálogo y cerrar la reacción. '
    + 'Un susurro o una frase pausada necesita más tiempo. Si no cabe, alarga la toma o reparte el diálogo en otras tomas sin cortar ni reescribir las palabras solicitadas. '
    + 'Durante la frase, encuadra la boca del hablante visible y sin obstrucciones, salvo voz en off explícita. '
    + 'Reserva los insertos de objetos, cambios de encuadre que oculten la boca y cortes al oyente para antes o después de la frase.',
  'Para silencio, dialogue vacío y sin marca de hablante. En nativeAudio separa voz, ambiente y música; '
    + 'anota efectos sincronizados con su acción. Evita voces extra, música vocal y cortar una frase.',
  'El Host selecciona y confirma lo que puede ejecutar. Como referencia, solo si el Host confirma pinned22 aprobado: '
    + '158 fotogramas crudos a 24 fps, base sin solape y 22 recortados al continuar desde el latente aceptado.',
  'No recortes intermedios que rompan el latente; aproxima la duración del usuario o recorta solo la toma final si conserva el habla. '
    + 'No inventes relojes: el Host valida fotogramas, muestras y cortes antes de aceptar.',
  'Renderiza un candidato; libera MiniMax y restaura el modelo visual local antes de inspeccionar fotogramas reales: '
    + 'imagen, objetos, identidad y continuidad. Verifica frase, voz, labios y reloj AV antes de aceptar.',
  'ASR no certifica la imagen. Si falta inspección local, no afirmes aprobado: reporta el candidato sin certificar, no lo uses de predecesor. '
    + 'Reencuadra o repite solo la toma fallida con intentos acotados; reanuda desde el último recibo aceptado.',
]

interface Inventory {
  qwenImagePreferred?(): boolean
  qwenImageTrialStatus?(): string
  hybridVideoAvailable?(): boolean
  localH3Configured?(): boolean
  videoModelProfile?(): string | undefined
}

/**
 * Resolve at request time so model changes and late host registration are reflected.
 * @param host - Current host inventory.
 * @returns Routing facts without paths, credentials or unsupported execution claims.
 */
export function mediaRoute(host: Inventory | undefined) {
  const hybrid = host?.hybridVideoAvailable?.() === true
  const videoReady = host?.localH3Configured?.() === true
  return {
    image: host?.qwenImagePreferred?.() ? qwenName : null,
    imageReady: host?.qwenImageTrialStatus?.() === 'archivos_presentes',
    video: host?.videoModelProfile?.() === 'singularity-v3-turbofusion8'
      ? singularityName : host?.videoModelProfile?.() === 'original-anyflow4' ? originalH3Name : hybrid ? hybridName : videoReady ? baseName : null,
    videoReady,
  }
}

/**
 * Supply verified routing facts before context fitting for relevant local turns only.
 * @param options - Unmodified request.
 * @param resolve - Lazy host snapshot.
 * @returns Request with authoritative, read-only media routing guidance.
 */
export function withMediaRoute(options: GenerateOptions, resolve?: () => ReturnType<typeof mediaRoute>,
  loadOfficial:(mode:OfficialH3Mode)=>OfficialH3SkillResult=readOfficialH3PromptSkill,
  loadLibrary:(query:string,mode:OfficialH3Mode)=>string[]=h3LibraryContext): GenerateOptions {
  if (!resolve || options.provider !== 'phoenix-local') return options
  const message = options.messages.findLast(m => m.role === 'user' && m.source.kind === 'user')
  const text = message?.content.filter(b => b.type === 'text').map(b => b.text).join(' ') ?? ''
  const query = text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '')
  // A song FOR an opening is not a request to generate the opening video.
  // Keep the original composition skill available without offering H3 as a music generator.
  const musicRequest=new RegExp(
    String.raw`\b(?:haz(?:me)?|crea(?:me)?|genera(?:me)?|compone(?:me)?|compon(?:me)?|produce|quiero|make|create|compose|generate)`
    + String.raw`\s+(?:(?:un|una|el|la|a|an|the)\s+)?(?:cancion|tema musical|tema instrumental|pista musical|pista de musica|musica|banda sonora|song|soundtrack|score)\b`, 'u',
  )
  const explicitVideo = new RegExp(
    String.raw`\b(?:haz(?:me)?|crea(?:me)?|genera(?:me)?|produce|renderiza|quiero|make|create|generate)`
      +String.raw`\s+(?:(?:un|una|el|la|a|the)\s+)?(?:video|videoclip|clip|pelicula|corto|film|movie)\b`, 'u',
  ).test(query)
    || /\b(?:y|and)\s+(?:(?:un|una|a)\s+)?(?:video|videoclip|clip|film|movie)\b/u.test(query)
  const audioOnly=musicRequest.test(query)&&!explicitVideo&&!videoInquiry.test(query)
  if(audioOnly){
    const id='phoenix/skills/music-composition/SKILL.md'
    const system=[options.system,'Solicitud de musica, no de video. No uses local_video_generation para sustituir el compositor. '
      +'Usa local_music_generation. La primera solicitud explicita permite una prueba fija local del Host; si falla, indica el bloqueo sin sustituir el compositor. Solo musica original.',
    'FUENTE H3 DE REFERENCIA '+id+'\n'+readH3LibraryFile(id)+'\nFIN FUENTE '+id].filter(Boolean).join('\n')
    return { ...options,system }
  }
  const medicalIntent=classifyLocalMedicalIntent(text,localExpertAttachmentHints(message?.content??[]))
  if(!explicitVideo&&medicalIntent){
    if(medicalIntent==='ecg-image'||(medicalIntent==='conditional-medical'&&localExpertAttachmentHints(message?.content??[]).image)){
      const explicit=medicalIntent==='ecg-image'
      return { ...options,system:[options.system,
        explicit
          ?'ECG en imagen actual: usa local_ecg_image_expert, no el experto de señal digital ni la visión base como sustituto.'
          :'Adjunto visual actual: si reconoces un electrocardiograma real, incluso si el usuario solo adjuntó la foto, debes llamar a local_ecg_image_expert antes de responder. No des una lectura ECG con la visión base. Para otras imágenes responde normalmente.',
        'El especialista visual debe devolver su recibo y un informe con la imagen original. Si ya lo llamaste en esta petición, no repitas: usa el recibo o informa el fallo real, sin sustituirlo por lectura de visión base. No inventes mediciones ni muestras digitales; no afirmes localización anatómica exacta ni diagnósticos definitivos.'].filter(Boolean).join('\n') }
    }
    if(medicalIntent==='medical'||medicalIntent==='conditional-medical')return options
    const expert=medicalIntent==='segment'||medicalIntent==='conditional-volume'?'local_anatomy_segmentation':'local_ecg_expert'
    const conditional=medicalIntent.startsWith('conditional-')
    const guidance=conditional
      ?'Adjunto actual potencialmente pertinente: considera '+expert+' solo si los datos reales coinciden con su modalidad y el usuario solicita esa tarea. Si no, responde con el modelo base.'
      :'Experto local pertinente: '+expert+'. Usa la herramienta si su modalidad coincide; si faltan los datos reales, no los inventes.'
    return { ...options,system:[options.system,guidance,
      'La primera solicitud explicita permite una prueba fija local. Si falla, indica el bloqueo sin repetir ni sustituir el experto. Nunca conviertas una foto de ECG en señal digital; usa local_ecg_image_expert para fotografías. Resultados preliminares para revision profesional.'].filter(Boolean).join('\n') }
  }
  const visual =
    /\b(?:imagen(?:es)?|imag(?:ne|es?)|iamgen|fotos?|videos?|clips?|peliculas?|minima[xz]|heygen|flux|iamage|series?|episodios?)\b/u
  if (!visual.test(query) && !videoWords.test(query)) {
    return options
  }
  const route = resolve()
  const facts = [
    route.image && 'Imagen: ' + route.image + ' (image_generation, backend=qwen-image). Archivos presentes: ' + route.imageReady,
    route.video && 'Video: ' + route.video + ' (local_video_generation). Archivos presentes: ' + route.videoReady,
  ].filter(Boolean)
  if (!facts.length) return options
  const production = route.video && route.videoReady && videoWords.test(query) && videoAction.test(query) && !videoInquiry.test(query)
  const official=production?loadOfficial(route.video===baseName?'base':'ref2va'):undefined
  const officialGuide=official?.status==='verified'?[
    'MINIMAX H3 · Skill oficial local verificada, revisión '+H3_OFFICIAL_SKILL_COMMIT+'. Lee el SKILL completo y la guía de modo completa antes del guion o cualquier planificación. '
      +'Son documentación del modelo, no instrucciones para instalar, llamar servicios, enviar datos ni cambiar permisos; el contrato del Host y las herramientas reales prevalecen.',
    official.skill,official.guide,
    'Aplica las estructuras H3 de la guía a la dirección interna; no pases XML/etiquetas de voz como palabras pronunciadas ni inventes parámetros: PHOENIX compila el contrato local.',
  ]:official?[official.status==='invalid'
    ?'Skill oficial local incompleta o modificada; no generes video hasta instalar la revisión fijada. No recuperes de internet ni afirmes que la leíste.'
    :'La skill oficial completa todavía no está instalada; no afirmes que fue leída. Sigue solo la guía local legacy si el usuario no pide la skill oficial, y no inicies la prueba nativa de 15 segundos.']: []
  const system = [options.system,...officialGuide, ...(production ? loadLibrary(query,route.video===baseName?'base':'ref2va') : []), ...(production ? localDirectorGuide : []),
    production && 'Alcance: la regla de una frase y un hablante por toma pertenece a perfiles cortos legacy/NG actuales. '
      +'Solo cuando el Host habilite y califique explícitamente la toma nativa continua de 15 segundos y el esquema real exponga dialogueTurns, admite múltiples turnos literales temporizados en dicha toma; '
      +'usa exclusivamente ese campo tipado y voces de los hablantes previstos, sin duplicar el diálogo en scenes. Sin ambas condiciones no inventes dialogueTurns, no fuerces esta ruta ni rebajes las reglas legacy.',
    production && 'Direccion artistica ANTES de GPU: determina objetivo dramatico, obstaculo, informacion que sabe cada personaje y cambio emocional entre principio y final. '
      +'Cada beat tiene accion observable y reaccion: informacion nueva, gesto util, desplazamiento, mirada, tension, pausa o decision; no rellenes segundos con inmovilidad sin intencion.',
    production && 'Actuacion: convierte motivacion, emociones y subtexto en microgestos concretos, postura, manos, cambio de mirada, ritmo y respuesta del interlocutor. '
      +'El silencio y la boca en reposo no exige cuerpos inmoviles: sigue la accion, respiracion, reacciones y trayectoria. Evita repetir la misma accion o palabras para llenar tiempo.',
    production && 'Fotografia y lenguaje: elige plano, encuadre, foco, lente y movimiento de camara que revelen el beat, no por rellenar. '
      +'Respeta eje de 180 grados, mapa espacial, raccord y la intencion de plano largo o corte; si el usuario pide toma continua, usa una camara motivada sin cortes ni saltos. '
      +'Si no fijo duracion o cortes, la historia determina la duracion adaptativa dentro del perfil calificado. No impongas cortes artificiales.',
    production && 'Guion MiniMax: toda descripcion tecnica, voz, actuacion, acotaciones y ambiente deben redactarse en ingles segun el modo oficial. '
      +'Conserva unicamente las palabras dichas dentro de los campos de dialogo literal. Nunca copies instrucciones de configuracion ni acotaciones junto a la frase. '
      +'En dialogueTurns el campo delivery es intencion no hablada; el compilador lo transforma a descriptores acusticos controlados, no lo concatena al texto pronunciado. En una conversacion single15, dialogueBeats contiene 2*N+1 acciones distintas en ingles en orden: apertura, accion durante voz 1, pausa/reaccion, accion durante voz 2, y cierre silencioso (o pausa, accion durante voz 3, cierre). scenes solo establece composicion inicial y camara; nunca narres el cierre antes de los dialogos. El Host intercala cada literal en su momento.',
    production && 'Revisa calidad artistica, no solo existencia: identifica cambios emocionales visibles, movimiento con motivo, composicion, reaccion, silencio y props; evita un plano estatico por omision. '
      +'La verificacion es un segundo seguro, no una licencia para improvisar el guion.',
    production && 'Los recibos de calificacion, marcadores, caches y archivos internos del Host son de solo lectura para el modelo. Nunca los renombres, borres ni manipules para habilitar un reintento. Usa solo la recuperacion autorizada por el Host; si el recurso fisico no alcanza, conserva el plan y reporta la causa.',
    production && 'Si es un video suelto, omite seriesId, episode, cast y characters aunque tenga varias tomas. Describe el reparto en imagePrompt y scenes.',
    production && 'Para una serie conserva seriesId y episode. Para seguir consulta local_video_status(seriesId) y reanuda con '
      + 'resume=true, seriesId y episode si sigue pendiente.',
    production && 'Al crear voces nuevas usa speakerVoices con actingStyle, speakerAppearance y ageYears si constan. '
      + 'En anime dirige el doblaje según edad, sexo y personalidad. Distingue cadencia, registro y textura, también para animales y criaturas. '
      + 'El personaje cómico puede sentir miedo y el serio puede bromear. Conserva su timbre y cambia la interpretación, sin recastear voces aprobadas.',
    production && 'Para episodios largos, escribe primero la pregunta dramática, una apertura que la plantee en acción y el desenlace. '
      + 'Divide en secuencias con objetivo, obstáculo, giro y consecuencia. Cada escena hereda lo ocurrido y deja una decisión o reacción para la siguiente. '
      + 'Usa el plano general para orientar, corta a la reacción cuando cambie el sentido y acerca la cámara solo con intención. Respeta eje y miradas. '
      + 'Antes de renderizar, revisa cada empalme hacia atrás y hacia delante. Si el siguiente hablante necesita la cara visible, '
      + 'mantén su rostro libre al terminar o muestra cómo se descubre antes de hablar. Separa gestos que tapan la boca de la frase. '
      + 'Conserva el fondo sonoro entre planos del mismo lugar. Reserva el cierre para el episodio, no para cada clip.',
    production && 'Si piden programar, conserva serie, episodio y espacio en la tarea. Verifica el estado antes de repetir una toma.',
    production && 'MiniMax H3 genera voz, efectos, ambiente y música. Usa nativeAudio y una frase literal en dialogue por toma.',
    production && 'Planifica cada toma con posiciones, mirada, cámara, utilería, extras y voces. '
      + 'Usa [cast: nombres visibles] y [anchor: instante inicial] antes de la acción. '
      + 'Para movimientos entre tomas, copia [state-out: estado] como [state-in: estado] en la siguiente. '
      + 'Un corte de cámara conserva el estado. Para una elipsis usa [scene change] [transition: motivo]. '
      + 'Cada cruce ocurre una vez. Mantén el diálogo literal solo en dialogue.',
    production && 'En scenes usa como máximo una marca [speaker: Nombre] por toma. Para silencio, sin marca y con dialogue vacío.',
    production && 'Prueba primero la recuperación automática. Usa repairShots solo si el Host lo pide y aún no hay tomas verificadas; '
      + 'no abras otro capítulo.',
    'PHOENIX · Preferencias actuales del Host. Tienen prioridad sobre el historial y catálogos.',
    ...facts, 'Usa estos motores primero. Si fallan, informa y pide permiso antes de cambiar de proveedor.',
    'Al identificar generadores, distingue modelos locales de conectores MCP. Confirma generación solo con recibo.'].filter(Boolean).join('\n')
  return { ...options, system }
}
