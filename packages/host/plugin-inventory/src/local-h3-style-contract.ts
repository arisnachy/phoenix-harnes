/** Consistency of the authored visual medium applies to the entire frame, not
 * just the protagonists. A hybrid medium can be an explicit creative choice. */
export const H3_STYLE_PLAN_CONTRACT=
  'El estilo visual aprobado se aplica a TODA la imagen: primer plano, fondo, extras, objetos, vehiculos, arquitectura y efectos. '
  +'Por defecto un anime conserva su medio en interiores y exteriores. No mezcles anime con imagen real accidentalmente. '
  +'Una estetica hibrida es valida solo cuando el estilo o la direccion artistica aprobada especifica expresamente '
  +'que regiones o elementos usan cada medio y conserva esa asignacion entre tomas. '
  +'Una referencia accidentalmente hibrida, iluminacion realista, profundidad de campo o materiales detallados no autorizan cambiar el medio. '
  +'En environment registra el estilo esperado de protagonistas, extras, entorno y objetos; marca gap si el plan contradice la intencion explicita. '
  +'No inventes un cambio de estilo para solucionar un empalme ni rechaces una mezcla expresamente elegida. '

export const H3_STYLE_EVIDENCE_CONTRACT=
  'En style, inspecciona por separado protagonistas, fondo/interior/exterior, extras, objetos/vehiculos y efectos que sean visibles. '
  +'No apruebes por el estilo del rostro si el fondo o las personas y vehiculos al fondo contradicen el medio aprobado. '
  +'Anime con texturas, iluminacion naturalista o perspectiva fotografica puede seguir siendo anime: identifica evidencia concreta del medio. '
  +'Si la direccion artistica aprobada solicita expresamente un estilo hibrido, valida la asignacion de medios a sus regiones y su continuidad. '
  +'No infieras autorizacion de una referencia hibrida por accidente; evita cambiar un estilo autorizado a otro. '
  +'Marca mismatch solo ante una contradiccion visible y concreta, identifica region, elemento y fotograma en reason. '
  +'Si la region relevante no se ve con suficiente detalle, usa unclear sin inventar defectos. '

/** Track actual object-local structure rather than apparent screen coordinates.
 * No fabricated counts or conventions for structures that were not specified. */
export const H3_PROP_TOPOLOGY_PLAN_CONTRACT=
  'Define en propStates la identidad y topologia estable de objetos relevantes y arquitectura fija: '
  +'forma, cantidad de piezas visibles/conocidas, puntos de union y relacion espacial en coordenadas del propio objeto. '
  +'Mantiene las mismas piezas y conexiones al abrir, cerrar, usar o cambiar de encuadre; una accion prevista permite cambios fisicos motivados. '
  +'Distingue el objeto completo del componente manipulado, su soporte, estado y punto exacto de agarre. Selecciona una herramienta de escala y fuerza compatibles; respeta gravedad y apoyo. '
  +'Conserva forma, volumen y conexiones: no permitas deformaciones ni desplazamientos espontaneos al soltar, caer o tocar un objeto; solo cambios motivados por la accion y material previstos. '
  +'No inventes componentes, cantidades ni lados no especificados por el diseno o las referencias aprobadas; registra desconocido cuando corresponda. '
  +'Un giro de camara, reflejo o cambio de perspectiva puede invertir izquierda/derecha en pantalla sin cambiar el objeto. '
  +'Marca gap solo cuando una contradiccion del diseno o de la relacion fisica es concreta y sin transicion justificada. '

export const H3_PROP_TOPOLOGY_EVIDENCE_CONTRACT=
  'En props, compara la topologia del mismo objeto y arquitectura fija durante toda la accion: forma, cantidad de piezas, '
  +'puntos de union, conexiones, orientacion y relaciones espaciales de sus componentes en el propio objeto. '
  +'Detecta duplicaciones, piezas que aparecen sin motivo, deformaciones y uniones fisicamente incompatibles, '
  +'aunque color, identidad general, estilo y empalme sean correctos. Incluye el elemento, pieza, relacion y fotograma concretos en reason. '
  +'Comprueba si la herramienta agarra el componente previsto y no el objeto completo, si la escala y el contacto son plausibles y si el soporte y la gravedad son coherentes. '
  +'Compara antes, durante y despues de un impacto o liberacion: la forma, dimensiones y ensamblaje no cambian sin causa fisica visible compatible con su material. '
  +'Una inversion izquierda/derecha por contraplano, reflejo, perspectiva o mecanismo de apertura no es por si sola un defecto. '
  +'Distingue piezas en caras distintas, disenos simetricos, variantes legitimamente construidas y transformaciones previstas. '
  +'No supongas una cantidad normal universal. Una pieza oculta, no visible, de diseno desconocido o en otra cara requiere evidencia; '
  +'usa unclear si no se puede confirmar, mismatch solo si la contradiccion es visible y concreta. '

/** Geometry and physically plausible manipulation apply across native shots. */
export const H3_PROP_PHYSICS_RENDER_CONTRACT=
  'Distinguish the whole object from the individual component being manipulated; preserve the rest on its established support. '
  +'Match tool scale, grip and contact to the intended component. Respect gravity, support, release and physically plausible trajectories. '
  +'Preserve each object shape, size and connections before, during and after contact or impact; no unmotivated deformation, duplication or substitution. Only show authored, physically justified material changes. '
