const ExcelJS = require('exceljs');
const { fillExcelTemplateMultiSheet, addImageInRange } = require('./excelFill');

// Convierte a numero si es valido (ej. "420" -> 420) para que Excel lo trate como numero.
function numOr(val) {
  if (val === undefined || val === null || val === '') return val;
  const n = Number(val);
  return Number.isFinite(n) ? n : val;
}

// Cuadricula 2x2 de fotos debajo del encabezado "INFORME FOTOGRAFICO" (columnas 0-indexadas
// C..F y H..K, igual que en los informes reales). `r` = fila 0-indexada del encabezado + 1.
const FOTO_GRID = (r) => [
  { tl: { col: 2, row: r }, br: { col: 6, row: r + 9 } },
  { tl: { col: 7, row: r }, br: { col: 11, row: r + 9 } },
  { tl: { col: 2, row: r + 10 }, br: { col: 6, row: r + 19 } },
  { tl: { col: 7, row: r + 10 }, br: { col: 11, row: r + 19 } },
];

function findRowWithText(sheet, text) {
  let found = null;
  sheet.eachRow((row, n) => {
    if (found) return;
    const v = row.getCell(2).value;
    if (typeof v === 'string' && v.trim().toUpperCase() === text) found = n;
  });
  return found;
}

/** Inserta hasta 4 fotos de cada periodo en su hoja, en el bloque INFORME FOTOGRAFICO. */
async function insertFotosInformes(filePath, periodos) {
  if (!periodos.some((p) => (p.fotos || []).length)) return;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  workbook.worksheets.forEach((sheet, i) => {
    const fotos = (periodos[i] && periodos[i].fotos) || [];
    const header = findRowWithText(sheet, 'INFORME FOTOGRAFICO');
    if (!header || !fotos.length) return;
    FOTO_GRID(header).forEach((slot, j) => {
      if (fotos[j]) addImageInRange(workbook, sheet, fotos[j].path, slot.tl, slot.br);
    });
  });
  await workbook.xlsx.writeFile(filePath);
}

const CAPACITY = 8;
const ACTIVIDAD_ROWS = [26, 27, 28, 29, 30, 31];
const PLAN_ROWS = [37, 38, 39, 40, 41, 42];
// Seccion completa "PROGRAMA DE ACTIVIDADES SIGUIENTE PERIODO" (filas en blanco + encabezado + 6
// items + blanco). En el ultimo informe no hay siguiente periodo: se quita toda la seccion,
// dejando una sola fila en blanco antes de INFORME FOTOGRAFICO (igual que los informes reales).
const PLAN_SECTION_ROWS = [32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43];

/**
 * Genera el libro de Informes Semanales (formato "complejo": bacheo asfaltico,
 * bacheo hidraulico, sello de juntas, pavimentacion menores). Hasta 8 hojas de
 * periodo, cada una con hasta 6 actividades y 6 items de plan para el siguiente
 * periodo; lo no usado se recorta.
 */
async function buildComplexInformeSemanal(templatePath, common, periodos, outPath) {
  const usados = periodos.slice(0, CAPACITY);

  const perSheetData = usados.map((p) => {
    const metrosEjecutados = Number(p.metros_ejecutados);
    const totalMetros = Number(common.total_metros);
    const avanceFisicoFrac = totalMetros > 0 && Number.isFinite(metrosEjecutados)
      ? metrosEjecutados / totalMetros
      : '';
    const avanceTiempoPct = common.plazo_dias
      ? Math.round((Number(p.dias_transcurridos) / Number(common.plazo_dias)) * 100)
      : '';

    const actividades = (p.actividades || []).filter((a) => a && String(a).trim() !== '');
    const plan = (p.plan || []).filter((a) => a && String(a).trim() !== '');

    const data = {
      numero_informe: p.numero,
      periodo_informe: p.periodo || '',
      dias_transcurridos_periodo: p.dias_transcurridos,
      metros_ejecutados: numOr(p.metros_ejecutados),
      avance_fisico_periodo_frac: avanceFisicoFrac,
      avance_tiempo_periodo_pct: avanceTiempoPct,
      _trimRowBlocks: [
        { rowNumbers: ACTIVIDAD_ROWS, keep: Math.max(1, Math.min(6, actividades.length)) },
        plan.length
          ? { rowNumbers: PLAN_ROWS, keep: Math.min(6, plan.length) }
          : { rowNumbers: PLAN_SECTION_ROWS, keep: 1 },
      ],
    };
    ACTIVIDAD_ROWS.forEach((_, i) => {
      data[`actividad_periodo_${i + 1}`] = actividades[i] ?? '';
    });
    PLAN_ROWS.forEach((_, i) => {
      data[`plan_periodo_${i + 1}`] = plan[i] ?? '';
    });
    return data;
  });

  await fillExcelTemplateMultiSheet(templatePath, common, perSheetData, outPath, { keepSheets: usados.length });
  await insertFotosInformes(outPath, usados);
  return outPath;
}

module.exports = { buildComplexInformeSemanal };
