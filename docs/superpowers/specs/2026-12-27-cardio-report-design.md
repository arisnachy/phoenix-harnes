# PHOENIX Cardio Report — diseño aprobado 2026-12-27

Objetivo: entregar un informe electrocardiográfico visual y profesional, totalmente local, para múltiples familias de alteraciones, no exclusivamente infarto o bloqueo. Adjuntar PDF y vista en Desktop a partir del mismo registro autorizado; no reconstruir trazados de fotografías ni inventar mediciones. Usar ECG-FM, medición separada y evidencia por derivación; Qwen4 interpreta las limitaciones, no sustituye la medición.

Enfoque elegido: análisis digital calibrado + render vectorial determinista + motor de evidencia topográfica. Alternativas descartadas: imagen generativa de un informe (puede inventar trazos, valores y lesiones), segundo LLM médico (latencia y no mide señales), convertir puntuaciones crudas ECG-FM en diagnóstico (no calibradas).

MVP: PDF en español, 12 canales reales, tiempo y voltaje calibrados, todas las ventanas y puntuaciones originales de ECG-FM, aviso permanente de uso investigativo, entradas inválidas rechazadas, sin datos externos. Informe firmado por hash de entrada, modelo y PDF, sin datos clínicos inventados. Medición automática y localización deben ser calificadas por separado antes de afirmar utilidad clínica. No certeza anatómica, oclusión exacta, urgencia individual ni porcentaje de riesgo derivado de una puntuación no calibrada. Las fotos quedan en ruta visual cualitativa hasta validar digitalización.

Dirección de ampliación: fiduciales medidos y comprobados (P, QRS, T, ST/J, eje), marcas por derivación y ventana, mapa esquemático de regiones coronarias y conducción, causalidad no inferida, categorías de ritmo, conducción, isquemia/lesión, hipertrofia, repolarización y artefactos. Validar con registros públicos anotados y conjunto independiente, métricas sensibilidad/especificidad, falsos negativos y abstención por mala señal. Correlación clínica obligatoria, urgente cuando procede según criterio clínico; no automatizar tratamiento. Mantener 100% local, sin reiniciar Desktop mientras esté ocupado.

## Resultados preliminares del laboratorio (27 dic 2026)

18 registros únicos, PTB-XL 1.0.3 fold 10 (20 selecciones; dos registros tienen ASMI y LVH). ECG-FM procesa 10 s en CPU, dos ventanas completas. Puntuaciones altas de otras categorías incluso en referencias NORM: no convertirlas en probabilidades ni declaraciones clínicas. PDF auténtico verificado visualmente. Comparación exploratoria contra PTB-XL+ 12SL (no gold standard clínico independiente):
- NeuroKit2 DWT: MAE PR 36.21 ms, QRS 65.33 ms, QT 43.69 ms, rechazado.
- OpenECG 0.14.0 Rust int8, medianas entre 8 derivaciones: MAE PR 12.86 ms, QRS 19.89 ms, QT 18.08 ms. Aún errores importantes e intervalos PR falsos en registros con PR de referencia ausente.
- Fusión multiderivación OpenECG con 6+ leads y abstención: MAE PR 9.07 ms (14 casos), QRS 22.17 ms (18), QT 18.22 ms (18); PR ausente correctamente en los cuatro casos sin PR de referencia. QRS máximo 78 ms de error; no habilitar para clínica. Debe estudiarse delineación distinta en ritmos irregulares y morfologías complejas. No inferir lesión de estos resultados.

La maqueta de diseño PTB-XL 172 usa explícitamente la etiqueta CRBBB pública, las mediciones 12SL de referencia, el trazado original y puntuación ECG-FM real; no es una predicción autónoma. El informe inicial de software permanece separado de esta maqueta. Debe conservarse trazabilidad de cada fuente.

## Fotografías y PDF de ECG

Evaluar ECG-Digitiser (ganador de PhysioNet Challenge 2024, https://github.com/felixkrones/ECG-Digitiser) y la calidad por derivación. Un registro impreso 3x4 suele mostrar segmentos de 2.5 s no simultáneos, por lo que NO se pueden rellenar ni sintetizar las muestras que ECG-FM requiere; conservar reloj y calibración, enrutando solo a análisis compatible. Si no hay calibración, derivaciones completas o señal recuperable, mantener interpretación cualitativa, mostrar original sin inventar medidas. Para cualquier familia diagnóstica, la región en el esquema tiene carácter orientativo, nunca confirma la ubicación anatómica exacta de una oclusión.
