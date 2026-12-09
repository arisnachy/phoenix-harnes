import { openSync, readSync, fstatSync, closeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MAX = 8192;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const phases = new Set(['assembled', 'linked', 'dispatch', 'terminal', 'no-terminal', 'attribution']);
const families = new Set(['policy', 'initiative', 'reality', 'windows', 'profile', 'learning', 'delegation', 'unknown']);
const count = x => Number.isSafeInteger(x) && x >= 0 ? x : null;
const ms = x => Number.isFinite(x) && x >= 0 ? Math.round(x) : null;
const duration = (after, before) => Number.isFinite(after) && Number.isFinite(before) && after >= before ? ms(after - before) : null;
const unique = rows => rows.length === 1 ? rows[0] : null;
const heading = (diagnosis, explanation, data = {}) => ({ diagnosis, explanation, ...data });

export function parseTrace(raw) {
  if (Buffer.byteLength(raw) > MAX) throw new Error('La fuente excede 8 KiB.');
  const lines = raw.replace(/^\uFEFF/, '').split('\n');
  const trailing = lines.pop();
  const complete = lines.filter(x => x.trim() !== '');
  if (complete.length > 16) throw new Error('La fuente excede 16 registros.');
  let invalid = 0;
  const records = [];
  for (const line of complete) {
    try {
      const r = JSON.parse(line);
      if (!r || !phases.has(r.phase) || typeof r.id !== 'string' || !UUID.test(r.id)
          || (r.phase === 'linked' && (typeof r.native !== 'string' || !UUID.test(r.native)))) invalid++;
      else records.push(r);
    } catch { invalid++; }
  }
  return { records, invalid, incompleteTail: Boolean(trailing?.trim()) };
}

export function diagnose({ records, invalid = 0, incompleteTail = false }, ui) {
  const caveats = [];
  if (incompleteTail) caveats.push('Se descartó un último registro incompleto.');
  if (invalid) return heading('no_concluyente', 'Hay registros completos inválidos.', { caveats, invalid });
  const assembled = unique(records.filter(r => r.phase === 'assembled'));
  const link = assembled && unique(records.filter(r => r.phase === 'linked' && r.id === assembled.id));
  if (!assembled || !link || records.some(r => r.phase === 'linked' && r.id !== assembled.id)) {
    return heading('no_concluyente', 'No hay un vínculo inequívoco entre un único paso de PHOENIX y Ollama.', { caveats });
  }
  const dispatch = records.filter(r => r.phase === 'dispatch' && r.id === link.native);
  const terminal = records.filter(r => r.phase === 'terminal' && r.id === link.native);
  const passNumbers = terminal.map(r => r.pass);
  if (passNumbers.some(p => !Number.isSafeInteger(p) || p < 1) || new Set(passNumbers).size !== passNumbers.length
      || terminal.length > dispatch.length) {
    return heading('no_concluyente', 'Los registros de pasadas son inconsistentes.', { caveats });
  }
  const inputComposition = Object.fromEntries([
    'systemChars', 'schemaChars', 'historyChars', 'humanChars', 'assistantChars',
    'toolResultChars', 'runtimeContextChars', 'messageCount', 'toolCount', 'approximateInputTokens',
  ].map(k => [k, count(assembled[k])]));
  const attribution = unique(records.filter(r => r.phase === 'attribution' && r.id === assembled.id));
  const sources = attribution && Array.isArray(attribution.rows) && attribution.rows.length <= families.size
    ? {
        projectedTextChars: count(attribution.projectedTextChars),
        attributionMetadataChars: count(attribution.serializedSectionsChars),
        families: attribution.rows
          .filter(row => Array.isArray(row) && row.length === 3 && families.has(row[0])
            && count(row[1]) !== null && count(row[2]) !== null)
          .map(([category, sections, chars]) => ({ category, sections, chars })),
      } : null;
  const attempts = dispatch.map(r => ({ bytes: count(r.nativeBytes), schemas: count(r.schemas), allocatedContext: count(r.num_ctx) }));
  const passes = terminal.sort((a, b) => a.pass - b.pass).map(r => ({
    pass: r.pass,
    input: count(r.input),
    cached: count(r.input) !== null && count(r.cached) !== null && r.cached <= r.input ? r.cached : null,
    prefillMs: ms(r.prefillMs),
    firstBridgeEventMs: ms(r.firstBridgeTextMs),
  }));
  const measuredUi = ui?.auditId === assembled.id && ui?.synthetic === true && ui?.visibility === 'foreground'
    ? { firstVisibleMs: duration(ui.firstTextAtMs, ui.sendAcceptedAtMs),
        confirmedCancelMs: duration(ui.cancelConfirmedAtMs, ui.sendAcceptedAtMs),
        stopRequestedMs: duration(ui.stopRequestedAtMs, ui.sendAcceptedAtMs) }
    : null;
  if (!measuredUi) caveats.push('No hay una medición de texto visible vinculada a este turno.');
  if (ui && !measuredUi) caveats.push('Se ignoró una medición de interfaz no vinculada o no visible.');
  if (records.some(r => ['dispatch', 'terminal', 'no-terminal'].includes(r.phase) && r.id !== link.native))
    caveats.push('Se ignoraron registros nativos ajenos al vínculo.');
  if (dispatch.length > 1) caveats.push('Hubo varias pasadas: no se atribuye toda la espera a la primera.');
  caveats.push('La composición es del ensamblado interno. El contexto incluye metadatos de atribución que no se envían al modelo.');
  const details = { inputComposition, sources, attempts, passes, ui: measuredUi, caveats };
  if (!passes.length) {
    return heading('no_concluyente', 'Ollama no entregó métricas terminales. No significa cero caché ni confirma una cancelación.', details);
  }
  const cold = passes.find(p => p.cached === 0 && p.input > 0
    && p.prefillMs >= 2000 && p.firstBridgeEventMs && p.prefillMs / p.firstBridgeEventMs >= 0.7);
  const slow = passes.find(p => p.input > 0
    && p.prefillMs >= 2000 && p.firstBridgeEventMs && p.prefillMs / p.firstBridgeEventMs >= 0.7);
  if (cold) return heading('procesamiento_de_entrada_sin_cache',
    'En una pasada vinculada, la lectura de la entrada dominó el tiempo hasta el primer evento del puente. Ollama reportó cero caché. No demuestra por sí solo por qué se perdió la caché ni cuándo apareció texto en pantalla.', details);
  if (slow) return heading('procesamiento_de_entrada',
    'En una pasada vinculada, la lectura de la entrada dominó el tiempo hasta el primer evento del puente. No demuestra por sí solo cuándo apareció texto en pantalla.', details);
  if (measuredUi?.firstVisibleMs >= 2000 && passes.every(p => p.firstBridgeEventMs !== null && p.firstBridgeEventMs < measuredUi.firstVisibleMs / 2))
    return heading('no_concluyente', 'El primer evento del puente fue rápido frente al texto visible. Puede ser una herramienta u otra pasada; no basta para culpar a la pantalla.', details);
  return heading('no_concluyente', 'Los datos no prueban todavía qué etapa dominó la espera.', details);
}

function readBounded(path) {
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX) throw new Error('La fuente debe ser un archivo de hasta 8 KiB.');
    const buffer = Buffer.alloc(MAX + 1);
    const n = readSync(fd, buffer, 0, buffer.length, 0);
    if (n > MAX) throw new Error('La fuente excede 8 KiB.');
    return buffer.subarray(0, n).toString('utf8');
  } finally { closeSync(fd); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!process.argv[2] || process.argv.length > 4) throw new Error('Uso: node informe.mjs trace.ndjson [ui.json]');
    if (!/(?:^|[\\/])trace\.ndjson$/i.test(process.argv[2])
        || (process.argv[3] && !/(?:^|[\\/])ui\.json$/i.test(process.argv[3]))) {
      throw new Error('Solo admite trace.ndjson y ui.json de la prueba sintética.');
    }
    const trace = parseTrace(readBounded(process.argv[2]));
    const ui = process.argv[3] ? JSON.parse(readBounded(process.argv[3])) : undefined;
    process.stdout.write(JSON.stringify(diagnose(trace, ui), null, 2) + '\n');
  } catch (e) {
    console.error(e instanceof SyntaxError ? 'El registro de interfaz no es JSON válido.' : 'No se pudo analizar una fuente de diagnóstico válida.');
    process.exitCode = 1;
  }
}
