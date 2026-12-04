const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const pdf = require('pdf-parse');

const { parseContrato } = require('./src/parseContrato');
const { parseOrdenInicio } = require('./src/parseOrdenInicio');
const {
  splitPeriods, parseSpanishDate, weeklyPeriodCount, formatShortDate,
} = require('./src/dateUtils');
const { generateExpediente } = require('./src/buildAll');
const { requestLogger, accessLogView, ADMIN_PATH } = require('./src/requestLogger');
const { bloqueo, BLOQUEADA } = require('./src/bloqueo');

const app = express();
// En Render la app corre detras de un proxy: asi req.ip es la IP real del cliente.
app.set('trust proxy', true);
const PORT = process.env.PORT || 4173;

const UPLOADS_DIR = path.join(__dirname, 'uploads');
const OUTPUT_DIR = path.join(__dirname, 'output');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

const PENDIENTE = '[PENDIENTE]';

const COMPLEX_TIPOS = new Set(['bacheo_asfaltico', 'bacheo_hidraulico', 'sello_de_juntas', 'pavimentacion_menores']);
const TIPO_LABEL = {
  terraceria: 'Terraceria', bacheo_asfaltico: 'Bacheo asfaltico', bacheo_hidraulico: 'Bacheo hidraulico',
  sello_de_juntas: 'Sello de juntas', pavimentacion_menores: 'Pavimentacion menores', sistemas: 'Sistemas',
};

// Actividades estandar que se precargan en cada informe (el usuario las puede editar/quitar).
// Tomadas de los informes semanales reales de bacheo asfaltico.
const ACTIVIDADES_POR_TIPO = {
  bacheo_asfaltico: [
    'Marcaje, corte y demolición de carpeta asfaltica en mal estado.',
    'Suministro, colocación, compactación y conformación de material selecto',
    'Imprimación del área a bachear',
    'Suministro, colocación compactación y conformación de mezcla asfáltica e = 0.07 m',
  ],
};

// Deduce el tipo de estimacion a partir del nombre del proyecto del contrato.
function detectarTipo(nombre) {
  const n = String(nombre || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (/SELLO DE JUNTAS/.test(n)) return 'sello_de_juntas';
  if (/NO PAVIMENTADA|TERRACERIA/.test(n)) return 'terraceria';
  if (/CONCRETO ASFALTICO|ASFALT/.test(n)) return 'bacheo_asfaltico';
  if (/CONCRETO HIDRAULICO|HIDRAULIC/.test(n)) return 'bacheo_hidraulico';
  return null;
}

// Campos que parseContrato/parseOrdenInicio intentan extraer de los PDF. Si el
// documento subido no trae alguno (o el parseo no lo reconoce), se marca como
// PENDIENTE en vez de quedar vacio sin explicacion.
const CAMPOS_DESDE_PDF = [
  'numero_contrato', 'numero_contrato_sufijo', 'numero_contrato_prefijo',
  'nombre_proyecto', 'ubicacion', 'alcalde_nombre',
  'contratista_nombre', 'contratista_nombre_tc', 'empresa_nombre',
  'monto_contrato', 'plazo_dias', 'multa_diaria_pct', 'garantia_pct', 'total_metros',
  'fecha_firma_contrato', 'fecha_orden_inicio', 'fecha_finalizacion',
  'depto_supervision', 'gerente_infraestructura', 'fecha_emision_orden',
];

const parseUpload = multer({ storage: multer.memoryStorage() });

// multer's default disk storage guarda los archivos sin extension; ImageRun de docx
// necesita la extension para saber el tipo de imagen, asi que la preservamos aqui.
const uploadStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => cb(null, `${crypto.randomUUID()}${path.extname(file.originalname)}`),
});
const generateUpload = multer({ storage: uploadStorage, limits: { fileSize: 25 * 1024 * 1024 } });

// Registro de peticiones (antes de static para ver todas; los estaticos se filtran adentro).
app.use(requestLogger);
// Ultimos accesos guardados en memoria (requiere la variable ADMIN_TOKEN; sin ella da 404).
app.get(ADMIN_PATH, accessLogView);
// Bloqueo por falta de pago (ver src/bloqueo.js). Va DESPUES del registro y de /admin/accesos
// para que el rastreo siga funcionando, y ANTES de todo lo demas para bloquear la app completa.
app.use(bloqueo);
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '2mb' }));

// -----------------------------------------------------------------
// POST /api/parse  -> sube Contrato + Orden de Inicio, devuelve datos pre-llenados
// -----------------------------------------------------------------
app.post(
  '/api/parse',
  parseUpload.fields([{ name: 'contrato', maxCount: 1 }, { name: 'ordenInicio', maxCount: 1 }]),
  async (req, res) => {
    try {
      const contratoFile = req.files?.contrato?.[0];
      const ordenFile = req.files?.ordenInicio?.[0];
      if (!contratoFile || !ordenFile) {
        return res.status(400).json({ error: 'Debes subir ambos PDF: Contrato y Orden de Inicio.' });
      }

      const contratoText = (await pdf(contratoFile.buffer)).text;
      const ordenText = (await pdf(ordenFile.buffer)).text;

      const contratoRes = parseContrato(contratoText);
      const ordenRes = parseOrdenInicio(ordenText);

      const errors = [...contratoRes.errors, ...ordenRes.errors];

      const fields = {
        ...contratoRes.data,
        ...ordenRes.data, // la Orden de Inicio manda si hay choque (fechas, numero de contrato)
      };

      // Campos que deberian venir de los PDF: si el parseo no los encontro, se marcan
      // como pendientes explicitamente (en vez de quedar en blanco sin aviso) para que
      // el usuario los vea y complete antes de generar el expediente.
      CAMPOS_DESDE_PDF.forEach((k) => {
        if (fields[k] === undefined || fields[k] === null || fields[k] === '') {
          fields[k] = PENDIENTE;
        }
      });

      const tipoEstimacion = req.body.tipoEstimacion || 'terraceria';
      const numPeriodos = tipoEstimacion === 'terraceria'
        ? 3
        : weeklyPeriodCount(fields.plazo_dias, tipoEstimacion === 'sistemas' ? 4 : 8);

      const start = parseSpanishDate(fields.fecha_orden_inicio);
      const end = parseSpanishDate(fields.fecha_finalizacion);
      const isComplex = COMPLEX_TIPOS.has(tipoEstimacion);
      const periods = start && end ? splitPeriods(start, end, numPeriodos, { contiguous: isComplex }) : [];

      // Aviso si el tipo elegido no coincide con lo que dice el contrato (ej. se eligio
      // "hidraulico" pero el proyecto es "CONCRETO ASFALTICO").
      const tipoDetectado = detectarTipo(fields.nombre_proyecto);
      const COMPARABLES = ['terraceria', 'bacheo_asfaltico', 'bacheo_hidraulico'];
      if (tipoDetectado && tipoDetectado !== tipoEstimacion
        && COMPARABLES.includes(tipoDetectado) && COMPARABLES.includes(tipoEstimacion)) {
        errors.push(`El contrato parece ser de tipo "${TIPO_LABEL[tipoDetectado]}" pero se eligio "${TIPO_LABEL[tipoEstimacion] || tipoEstimacion}". Revisa el tipo de estimacion.`);
      }
      const actDefault = ACTIVIDADES_POR_TIPO[tipoEstimacion] || [];

      const informes = Array.from({ length: numPeriodos }, (_, i) => i + 1).map((n) => {
        const p = periods[n - 1];
        return {
          numero: n,
          periodo: p ? p.label : PENDIENTE,
          periodo_corto: p ? `${formatShortDate(p.from)} AL ${formatShortDate(p.to)}` : PENDIENTE,
          dias_transcurridos: p ? p.diasTranscurridos : '',
          avance_fisico_pct: '',
          metros_ejecutados: '',
          actividades: actDefault.map((a) => `Se trabajó en ${a}`),
          plan: n < numPeriodos ? actDefault.map((a) => `Se continuará trabajando en ${a}`) : [],
        };
      });

      const prefill = {
        ...fields,
        jefe_mantenimiento_vias: fields.jefe_mantenimiento_vias || 'DENIS SANTIAGO GOMEZ RIVERA',
        director_infraestructura: fields.director_infraestructura || 'FREDY ORLANDO TABORA GONZALES',
        supervisor_nombre: fields.supervisor_nombre || '',
        supervisor_cargo: fields.supervisor_cargo || 'SUPERVISOR',
        contratista_cargo: fields.contratista_cargo || 'representante legal',
        centro_costo: tipoEstimacion === 'terraceria' ? '107' : PENDIENTE,
        numero_reserva: PENDIENTE,
        codigo_reserva: PENDIENTE,
        fecha_memo_avance: PENDIENTE,
        fecha_acuerdo_pago: PENDIENTE,
        fecha_acta_recepcion: PENDIENTE,
        avance_fisico_pct: 100,
        descripcion_actividades: `Mantenimiento por seguimiento de temporada de la red vial no pavimentada, procediendo a realizar los trabajos de conformación de rasante, perfilado de cunetas, afinamiento y compactación de calles, suministro, acarreo y colocación de material selecto, seguridad y señalización del proyecto y limpieza de desalojo de desperdicios, en ${fields.ubicacion || PENDIENTE}.`,
        actividad_1: 'Conformación de rasante, perfilado de cunetas, afinamiento y compactación de calles',
        actividad_2: 'Suministro, acarreo y colocación de material selecto',
        actividad_3: 'Señalización y seguridad vial',
        actividad_4: 'Acarreo de material de desperdicio',
      };

      res.json({ fields: prefill, informes, errors });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: 'No se pudo procesar los PDF: ' + e.message });
    }
  },
);

// -----------------------------------------------------------------
// POST /api/generate -> genera y descarga el expediente completo (.zip)
// -----------------------------------------------------------------
app.post(
  '/api/generate',
  generateUpload.any(),
  async (req, res) => {
    const sessionId = crypto.randomUUID();
    const outDir = path.join(OUTPUT_DIR, sessionId);
    try {
      const payload = JSON.parse(req.body.payload);
      const { fields, informes } = payload;

      const filesByField = {};
      (req.files || []).forEach((f) => {
        filesByField[f.fieldname] = filesByField[f.fieldname] || [];
        filesByField[f.fieldname].push(f);
      });

      const informesConFotos = informes.map((inf) => ({
        ...inf,
        fotos: (filesByField[`fotos_${inf.numero}`] || []).map((f) => ({ path: f.path })),
      }));

      const { zipPath } = await generateExpediente(fields, informesConFotos, outDir);

      res.download(zipPath, path.basename(zipPath), (err) => {
        // limpieza best-effort despues de enviar la descarga
        setTimeout(() => fs.rm(outDir, { recursive: true, force: true }, () => {}), 5000);
        (req.files || []).forEach((f) => fs.rm(f.path, { force: true }, () => {}));
        if (err) console.error('Error enviando el zip:', err);
      });
    } catch (e) {
      console.error(e);
      fs.rm(outDir, { recursive: true, force: true }, () => {});
      res.status(500).json({ error: 'No se pudo generar el expediente: ' + e.message });
    }
  },
);

app.listen(PORT, () => {
  console.log(`Generador de expedientes escuchando en http://localhost:${PORT}`);
  if (BLOQUEADA) console.log('[BLOQUEO] App BLOQUEADA por falta de pago (APP_BLOQUEADA=false para desbloquear).');
});
