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
