const path = require('path');
const fs = require('fs');
const archiver = require('archiver');
const ExcelJS = require('exceljs');
const { fillExcelTemplate, fillExcelTemplateMultiSheet, addImageInRange } = require('./excelFill');
const { fillWordTemplate } = require('./wordFill');
const { buildFotoReport } = require('./fotoReport');
const { buildComplexInformeSemanal } = require('./complexInforme');
const { buildSistemasInformes } = require('./sistemasInforme');
const { parseSpanishDate, formatSpanishDateLong } = require('./dateUtils');

const TEMPLATES_DIR = path.join(__dirname, '..', 'templates');

// Carpeta de plantillas (Ficha Tecnica / Informes Semanales) por tipo de estimacion.
// "sello_de_juntas" comparte formato con "bacheo_hidraulico" (mismo tipo de reparacion de pavimento).
const TYPE_DIR = {
  terraceria: 'terraceria',
  bacheo_asfaltico: 'bacheo_asfaltico',
  bacheo_hidraulico: 'bacheo_hidraulico',
  sello_de_juntas: 'bacheo_hidraulico',
  pavimentacion_menores: 'pavimentacion_menores',
  sistemas: 'sistemas',
};
const COMPLEX_TYPES = new Set(['bacheo_asfaltico', 'bacheo_hidraulico', 'sello_de_juntas', 'pavimentacion_menores']);
const MAX_ORDENES_CAMBIO = 4;

// Filas del bloque "Orden de Cambio" (oc_label_N/oc_monto_N) en la Ficha Tecnica de
// cada tipo, para recortar a la cantidad real de ordenes (ver buildOrdenesCambioData).
// Los demas tipos no tienen este bloque en su Ficha Tecnica.
const FICHA_TECNICA_OC_ROWS = {
  pavimentacion_menores: [15, 16, 17, 18],
  sistemas: [14, 15, 16, 17],
};

// Espacios para fotos en la Ficha Tecnica de cada tipo (rango de celdas 0-indexado
// tl..br), en el mismo lugar donde antes habia fotos de ejemplo incrustadas. Terraceria
// no tiene seccion de fotos en su Ficha Tecnica.
const FICHA_TECNICA_PHOTO_SLOTS = {
  bacheo_asfaltico: [
    { tl: { col: 1, row: 18 }, br: { col: 3, row: 25 } },
    { tl: { col: 3, row: 18 }, br: { col: 6, row: 25 } },
    { tl: { col: 3, row: 26 }, br: { col: 6, row: 33 } },
    { tl: { col: 1, row: 26 }, br: { col: 3, row: 33 } },
  ],
  bacheo_hidraulico: [
    { tl: { col: 0, row: 19 }, br: { col: 3, row: 35 } },
    { tl: { col: 3, row: 19 }, br: { col: 5, row: 35 } },
  ],
  pavimentacion_menores: [
    { tl: { col: 0, row: 20 }, br: { col: 2, row: 29 } },
    { tl: { col: 3, row: 20 }, br: { col: 4, row: 29 } },
  ],
  sistemas: [
    { tl: { col: 1, row: 28 }, br: { col: 2, row: 42 } },
    { tl: { col: 2, row: 28 }, br: { col: 4, row: 42 } },
    { tl: { col: 6, row: 28 }, br: { col: 7, row: 42 } },
  ],
};

/** Inserta hasta `slots.length` fotos (en orden) en los espacios reservados de un .xlsx ya generado. */
async function insertFotosInSlots(filePath, fotos, slots) {
  if (!slots || !slots.length || !fotos.length) return;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const sheet = workbook.worksheets[0];
  slots.forEach((slot, i) => {
    const foto = fotos[i];
    if (!foto) return;
    addImageInRange(workbook, sheet, foto.path, slot.tl, slot.br);
  });
  await workbook.xlsx.writeFile(filePath);
}

const DEFAULT_ACTIVIDADES = [
  'Conformación de rasante, perfilado de cunetas, afinamiento y compactación de calles',
  'Suministro, acarreo y colocación de material selecto',
  'Señalización y seguridad vial',
  'Acarreo de material de desperdicio',
];

function formatMoney(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return String(n);
  return num.toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function toTitleCase(str) {
  return String(str || '')
    .toLowerCase()
    .split(' ')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

// Convierte a numero solo si es un numero valido; si no (ej. "[PENDIENTE]" o vacio), conserva el texto tal cual.
function numOr(val) {
  if (val === undefined || val === null || val === '') return val;
  const n = Number(val);
  return Number.isFinite(n) ? n : val;
}

// El numero de contrato completo llega desde un unico campo del formulario; el prefijo/sufijo
// se derivan aqui en el servidor para no depender de campos ocultos que el usuario no ve ni edita.
function splitNumeroContrato(numeroContrato) {
  const m = String(numeroContrato || '').match(/^(.*-)(\d{4,5}-\d{3,4}-\d{4})\s*$/);
  if (m) return { prefijo: m[1], sufijo: m[2] };
  return { prefijo: '', sufijo: numeroContrato || '' };
}

// fields.ordenes_cambio: [{ label, monto }, ...] (opcional; usado por Pavimentacion Menores y Sistemas).
function buildOrdenesCambioData(fields) {
  const ordenes = Array.isArray(fields.ordenes_cambio) ? fields.ordenes_cambio : [];
  const montoBase = Number(fields.monto_contrato) || 0;
  const data = {};
  let total = montoBase;
  for (let i = 0; i < MAX_ORDENES_CAMBIO; i += 1) {
    const oc = ordenes[i];
    const monto = oc ? Number(oc.monto) || 0 : '';
    data[`oc_label_${i + 1}`] = oc ? (oc.label || '') : '';
    data[`oc_monto_${i + 1}`] = monto;
    if (oc) total += monto;
  }
  data.monto_total_pagar = total;
  data._ordenesCambioCount = ordenes.filter((o) => o && (o.label || o.monto)).length;
  return data;
}

// "NELSON ..., GERENTE GENERAL DE LA SOCIEDAD MERCANTIL DENOMINADA: CONSTRUCTORA A Y R, S. DE R.L. DE C.V."
// (formato de los informes reales). Si la empresa no es sociedad mercantil (S. DE R.L., S.A., ...)
// o no hay cargo, cae al formato anterior "NOMBRE REPRESENTANTE LEGAL DE EMPRESA".
function buildContratistaDescripcion(fields) {
  const nombre = String(fields.contratista_nombre || '').trim();
  const empresa = String(fields.empresa_nombre || '').trim();
  const cargo = String(fields.contratista_cargo || '').trim();
  if (!nombre && !empresa) return '';
  const esSociedad = /S\.?\s*DE\s*R\.?\s*L|S\.?\s*A\.?(\s|$|,)|SOCIEDAD/i.test(empresa);
  if (esSociedad && cargo && !/^representante legal$/i.test(cargo)) {
    return `${nombre}, ${cargo.toUpperCase()} DE LA SOCIEDAD MERCANTIL DENOMINADA: ${empresa}`;
  }
  return `${nombre} REPRESENTANTE LEGAL DE ${empresa}`;
}

function buildCommonData(fields) {
  const periodo = `De ${fields.fecha_orden_inicio} al ${fields.fecha_finalizacion}`;
  const { prefijo, sufijo } = splitNumeroContrato(fields.numero_contrato);
  const avanceFisicoPct = numOr(fields.avance_fisico_pct);
  return {
    numero_contrato: fields.numero_contrato,
    numero_contrato_prefijo: prefijo || 'MSPS.GINF-COND.TER-',
    numero_contrato_sufijo: sufijo,
    nombre_proyecto: fields.nombre_proyecto,
    ubicacion: fields.ubicacion,
    contratista_nombre: fields.contratista_nombre,
    contratista_nombre_tc: toTitleCase(fields.contratista_nombre),
    empresa_nombre: fields.empresa_nombre,
    empresa_nombre_tc: toTitleCase(fields.empresa_nombre),
    monto_contrato: numOr(fields.monto_contrato),
    monto_contrato_fmt: formatMoney(fields.monto_contrato),
    plazo_dias: numOr(fields.plazo_dias),
    total_metros: numOr(fields.total_metros),
    fecha_orden_inicio: fields.fecha_orden_inicio,
    fecha_finalizacion: fields.fecha_finalizacion,
    periodo_orden_inicio: periodo,
    periodo_ejecucion: periodo,

    gerente_infraestructura: fields.gerente_infraestructura,
    jefe_mantenimiento_vias: fields.jefe_mantenimiento_vias,
    director_infraestructura: fields.director_infraestructura,
    supervisor_nombre: fields.supervisor_nombre,
    supervisor_cargo: fields.supervisor_cargo || 'SUPERVISOR',
    contratista_cargo: fields.contratista_cargo || 'representante legal',
    contratista_descripcion: buildContratistaDescripcion(fields),

    centro_costo: fields.centro_costo,
    numero_reserva: fields.numero_reserva,
    codigo_reserva: fields.codigo_reserva,

    fecha_memo_avance: fields.fecha_memo_avance,
    fecha_acuerdo_pago: fields.fecha_acuerdo_pago,
    fecha_acta_recepcion_larga: (() => {
      const d = parseSpanishDate(fields.fecha_acta_recepcion);
      return d ? formatSpanishDateLong(d) : '';
    })(),

    avance_fisico_pct: avanceFisicoPct,
    avance_fisico_frac: typeof avanceFisicoPct === 'number' ? avanceFisicoPct / 100 : '',

    descripcion_actividades: fields.descripcion_actividades,
    actividad_1: fields.actividad_1 || DEFAULT_ACTIVIDADES[0],
    actividad_2: fields.actividad_2 || DEFAULT_ACTIVIDADES[1],
    actividad_3: fields.actividad_3 || DEFAULT_ACTIVIDADES[2],
    actividad_4: fields.actividad_4 || DEFAULT_ACTIVIDADES[3],

    ...buildOrdenesCambioData(fields),
  };
}

/**
 * Genera los 7 documentos del expediente en `outDir` y devuelve la ruta al .zip final.
 * `fields`: datos planos del formulario (ver buildCommonData).
 * `informes`: [{ numero, periodo, avance_fisico_pct, metros_ejecutados, dias_transcurridos, fotos:[{path}] }]
 */
async function generateExpediente(fields, informes, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const common = buildCommonData(fields);
  const sufijo = common.numero_contrato_sufijo || common.numero_contrato;
  const tipoDir = TYPE_DIR[fields.tipo_estimacion] || 'terraceria';

  const outputs = [];

  outputs.push(await fillExcelTemplate(
    path.join(TEMPLATES_DIR, 'ACUERDO_PAGO.xlsx'),
    common,
    path.join(outDir, `ACUERDO PAGO ${sufijo}.xlsx`),
  ));

  const ocRows = FICHA_TECNICA_OC_ROWS[fields.tipo_estimacion];
  const fichaTecnicaData = ocRows
    ? { ...common, _trimRowBlocks: [{ rowNumbers: ocRows, keep: common._ordenesCambioCount }] }
    : common;
  const fichaTecnicaPath = await fillExcelTemplate(
    path.join(TEMPLATES_DIR, tipoDir, 'FICHA_TECNICA.xlsx'),
    fichaTecnicaData,
    path.join(outDir, `FICHA TECNICA ${sufijo}.xlsx`),
  );
  const todasLasFotos = informes.flatMap((inf) => inf.fotos || []);
  await insertFotosInSlots(fichaTecnicaPath, todasLasFotos, FICHA_TECNICA_PHOTO_SLOTS[fields.tipo_estimacion]);
  outputs.push(fichaTecnicaPath);

  outputs.push(await fillExcelTemplate(
    path.join(TEMPLATES_DIR, 'SOLICITUD_FORMALIZACION.xlsx'),
    common,
    path.join(outDir, `SOLICITUD DE FORMALIZACION ${sufijo}.xlsx`),
  ));

  if (COMPLEX_TYPES.has(fields.tipo_estimacion)) {
    outputs.push(await buildComplexInformeSemanal(
      path.join(TEMPLATES_DIR, tipoDir, 'INFORMES_SEMANALES.xlsx'),
      common,
      informes,
      path.join(outDir, `INFORMES SEMANALES ${sufijo}.xlsx`),
    ));
  } else if (fields.tipo_estimacion === 'sistemas') {
    const sistemasFiles = await buildSistemasInformes(
      path.join(TEMPLATES_DIR, tipoDir, 'INFORME_SEMANAL.xlsx'),
      common,
      informes,
      outDir,
      sufijo,
    );
    outputs.push(...sistemasFiles);
  } else {
    const perSheet = informes.map((inf) => ({
      numero_informe: inf.numero,
      periodo_informe: inf.periodo,
      avance_fisico_pct: numOr(inf.avance_fisico_pct),
      metros_ejecutados: numOr(inf.metros_ejecutados),
      dias_transcurridos: numOr(inf.dias_transcurridos),
      avance_tiempo_frac: inf.dias_transcurridos && common.plazo_dias
        ? Number((inf.dias_transcurridos / common.plazo_dias).toFixed(4))
        : '',
    }));
    outputs.push(await fillExcelTemplateMultiSheet(
      path.join(TEMPLATES_DIR, tipoDir, 'INFORMES_SEMANALES.xlsx'),
      common,
      perSheet,
      path.join(outDir, `INFORMES SEMANALES ${sufijo}.xlsx`),
    ));
  }

  outputs.push(fillWordTemplate(
    path.join(TEMPLATES_DIR, 'MEMO_AVANCE_FISICO.docx'),
    common,
    path.join(outDir, `MEMO AVANCE FISICO ${sufijo}.docx`),
  ));

  // El Acta de Recepcion reemplaza al Memorando de Tesoreria en todos los tipos de estimacion.
  outputs.push(fillWordTemplate(
    path.join(TEMPLATES_DIR, 'ACTA_RECEPCION.docx'),
    common,
    path.join(outDir, `ACTA DE RECEPCION ${sufijo}.docx`),
  ));

  // Sistemas no usa un Informe Fotografico aparte: sus fotos van dentro de cada
  // INFORME SEMANAL.xlsx (ver buildSistemasInformes), igual que en los expedientes reales.
  if (fields.tipo_estimacion !== 'sistemas') {
    outputs.push(await buildFotoReport(
      common,
      informes,
      path.join(outDir, `INFORME FOTOGRAFICO ${sufijo}.docx`),
    ));
  }

  const zipPath = path.join(outDir, `Expediente ${sufijo}.zip`);
  await zipFiles(outputs, zipPath);

  return { files: outputs, zipPath };
}

function zipFiles(files, zipPath) {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(zipPath);
    const archive = archiver('zip', { zlib: { level: 9 } });
    output.on('close', () => resolve(zipPath));
    archive.on('error', reject);
    archive.pipe(output);
    files.forEach((f) => archive.file(f, { name: path.basename(f) }));
    archive.finalize();
  });
}

module.exports = { generateExpediente, buildCommonData };
