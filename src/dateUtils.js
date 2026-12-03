const MESES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

/** Convierte "LUNES 11 DE MAYO DE 2026" o "11 de mayo de 2026" a un Date (UTC, sin horas). */
function parseSpanishDate(str) {
  if (!str) return null;
  const m = str
    .toLowerCase()
    .match(/(\d{1,2})\s+de\s+([a-záéíóú]+)\s+de\s+(\d{4})/i);
  if (!m) return null;
  const day = Number(m[1]);
  const monthName = m[2].normalize('NFD').replace(/[̀-ͯ]/g, '');
  const monthIdx = MESES.findIndex((mes) => mes === monthName);
  if (monthIdx === -1) return null;
  return new Date(Date.UTC(Number(m[3]), monthIdx, day));
}

function formatSpanishDate(date) {
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const mes = MESES[date.getUTCMonth()];
  return `${dd} de ${capitalize(mes)} de ${date.getUTCFullYear()}`;
}

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function addDays(date, days) {
  const d = new Date(date.getTime());
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

function diffDays(a, b) {
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

/**
 * Divide el rango [start, end] en `n` periodos consecutivos de tamano similar.
 * Devuelve [{ from, to, label, diasTranscurridos }].
 */
function splitPeriods(start, end, n, opts = {}) {
  if (!start || !end) return [];
  // contiguous: periodos que NO comparten dia (18-23, 24-29, ...), como en los informes
  // reales de bacheo/sello/pavimentacion. Terraceria si repite el dia frontera (asi viene
  // en sus expedientes reales), por eso es opcional.
  if (opts.contiguous) return splitPeriodsContiguous(start, end, n);
  const totalDays = diffDays(start, end);
  const out = [];
  let cursor = start;
  for (let i = 0; i < n; i += 1) {
    const isLast = i === n - 1;
    const chunk = Math.round(totalDays / n);
    const to = isLast ? end : addDays(cursor, chunk);
    out.push({
      from: cursor,
      to,
      label: `Del ${formatSpanishDate(cursor)} al ${formatSpanishDate(to)}`,
      // +1 porque el dia de inicio cuenta como dia 1 (asi lo maneja la plantilla original)
      diasTranscurridos: diffDays(start, to) + 1,
    });
    cursor = to;
  }
  return out;
}

function splitPeriodsContiguous(start, end, n) {
  const totalDays = diffDays(start, end) + 1; // inclusivo: 18 sep -> 17 oct = 30 dias
  const chunk = Math.max(1, Math.round(totalDays / n));
  const out = [];
  let cursor = start;
  for (let i = 0; i < n && cursor <= end; i += 1) {
    const isLast = i === n - 1;
    let to = isLast ? end : addDays(cursor, chunk - 1);
    if (to > end) to = end;
    out.push({
      from: cursor,
      to,
      label: formatPeriodoCompacto(cursor, to),
      diasTranscurridos: diffDays(start, to) + 1,
    });
    cursor = addDays(to, 1);
  }
  return out;
}

/** "del 18 al 23 de septiembre de 2026" / "del 30 de septiembre al 05 de octubre de 2026". */
function formatPeriodoCompacto(from, to) {
  const dd = (d) => String(d.getUTCDate()).padStart(2, '0');
  const mes = (d) => MESES[d.getUTCMonth()];
  const sameYear = from.getUTCFullYear() === to.getUTCFullYear();
  if (sameYear && from.getUTCMonth() === to.getUTCMonth()) {
    return `del ${dd(from)} al ${dd(to)} de ${mes(to)} de ${to.getUTCFullYear()}`;
  }
  const fromTxt = sameYear ? `${dd(from)} de ${mes(from)}` : `${dd(from)} de ${mes(from)} de ${from.getUTCFullYear()}`;
  return `del ${fromTxt} al ${dd(to)} de ${mes(to)} de ${to.getUTCFullYear()}`;
}

/** "25 días del mes de julio del año 2026" (formato usado en el Acta de Recepcion). */
function formatSpanishDateLong(date) {
  const dd = date.getUTCDate();
  const dia = dd === 1 ? 'día' : 'días';
  const mes = MESES[date.getUTCMonth()];
  return `${dd} ${dia} del mes de ${mes} del año ${date.getUTCFullYear()}`;
}

function formatShortDate(date) {
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${date.getUTCFullYear()}`;
}

/** Cantidad de periodos semanales para un plazo dado, acotado a [1, max]. */
function weeklyPeriodCount(plazoDias, max) {
  const n = Math.ceil((Number(plazoDias) || 7) / 7);
  return Math.min(max, Math.max(1, n));
}

module.exports = {
  parseSpanishDate, formatSpanishDate, formatSpanishDateLong, formatShortDate, splitPeriods, formatPeriodoCompacto, diffDays, addDays, weeklyPeriodCount,
};
