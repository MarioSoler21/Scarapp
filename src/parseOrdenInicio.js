// Extrae los datos relevantes del texto de la "Orden de Inicio" (PDF de texto).

function clean(s) {
  return s.replace(/\s+/g, ' ').trim();
}

function parseOrdenInicio(text) {
  const raw = text.replace(/\r/g, '');
  const flat = clean(raw);
  const errors = [];
  const data = {};

  // El dia de la semana antes de la fecha es opcional y "DE"/"DEL" varian segun la plantilla
  const mInicio = flat.match(/FECHA DE INICIO:\s*((?:[A-ZÁÉÍÓÚÑ]+\s+)?\d{1,2}\s+DE\s+[A-ZÁÉÍÓÚÑ]+\s+DEL?\s+\d{4})/i);
  if (mInicio) {
    data.fecha_orden_inicio = clean(mInicio[1]).replace(/\bDEL\b/i, 'DE');
  } else {
    errors.push('No se encontro la FECHA DE INICIO en la Orden de Inicio');
  }

  const mFin = flat.match(/FINALIZACION DE LA OBRA:\s*((?:[A-ZÁÉÍÓÚÑ]+\s+)?\d{1,2}\s+DE\s+[A-ZÁÉÍÓÚÑ]+\s+DEL?\s+\d{4})/i);
  if (mFin) {
    data.fecha_finalizacion = clean(mFin[1]).replace(/\bDEL\b/i, 'DE');
  } else {
    errors.push('No se encontro la FINALIZACION DE LA OBRA en la Orden de Inicio');
  }

  // La etiqueta varia segun la plantilla: "TIEMPO DE DURACIÓN" o "TIEMPO DE EJECUCION"
  const mPlazo = flat.match(/TIEMPO DE (?:DURACI[OÓ]N|EJECUCI[OÓ]N):\s*(\d+)\s*DIAS CALENDARIO/i);
  if (mPlazo) data.plazo_dias = Number(mPlazo[1]);

  // El codigo de 2 a 6 letras (TER, BAS, PAV, etc.) depende del tipo de obra.
  const mNum = flat.match(/expediente No\.?\s*MSPS\.GINF-COND[.\-]([A-ZÁÉÍÓÚÑ]{2,6})-(\d{4,5}-\d{3,4}-\d{4})/i);
  if (mNum) {
    data.numero_contrato = `MSPS.GINF-COND.${mNum[1].toUpperCase()}-${mNum[2]}`;
    data.numero_contrato_sufijo = mNum[2];
  }

  const mDepto = flat.match(/a través del Departamento de\s+([A-ZÁÉÍÓÚÑ\s]+?),?\s*hasta su finalización/i);
  if (mDepto) data.depto_supervision = clean(mDepto[1]);

  // Firmante: "MSc. Luis Antonio Beltran Aleman \n Gerente de Infraestructura".
  // El titulo antes del nombre (MSc., Ing., Lic., Abog., etc.) es opcional y variable.
  const mGerente = flat.match(/Atentamente,\s*(?:[A-Za-zÁÉÍÓÚÑáéíóúñ]{2,6}\.\s*)?([A-ZÁÉÍÓÚÑa-záéíóúñ\s]+?)\s*Gerente de Infraestructura/i);
  if (mGerente) {
    data.gerente_infraestructura = clean(mGerente[1]).toUpperCase();
  } else {
    errors.push('No se encontro el nombre del Gerente de Infraestructura que firma la Orden de Inicio');
  }

  // La ciudad de emision puede variar; "Cortes"/"Cortés" es la mas comun pero no se asume.
  const mFechaEmision = flat.match(/San Pedro Sula,\s*[A-ZÁÉÍÓÚÑa-záéíóúñ]+,?\s*(\d{1,2}\s+de\s+[a-záéíóú]+\s+de\s+\d{4})/i);
  if (mFechaEmision) data.fecha_emision_orden = clean(mFechaEmision[1]);

  // Bloque del firmante contratista: "Señor (a) (res):" seguido de tres lineas
  // (nombre, cargo, empresa). El cargo varia entre plantillas (REPRESENTANTE LEGAL,
  // GERENTE GENERAL, APODERADO LEGAL, etc.), asi que se toma por posicion de linea
  // en vez de exigir un texto de cargo especifico.
  const idxSenor = raw.search(/Señor\s*\(a\)\s*\(res\):/i);
  if (idxSenor !== -1) {
    const afterLabel = raw.slice(idxSenor).replace(/Señor\s*\(a\)\s*\(res\):/i, '');
    const idxPresente = afterLabel.search(/Por medio de la presente/i);
    const bloque = idxPresente !== -1 ? afterLabel.slice(0, idxPresente) : afterLabel;
    const lineas = bloque.split('\n').map((l) => clean(l)).filter(Boolean);
    if (lineas[0]) data.contratista_nombre = lineas[0];
    if (lineas[1]) data.contratista_cargo = lineas[1];
    if (lineas[2]) data.empresa_nombre = lineas[2];
  }

  return { data, errors };
}

module.exports = { parseOrdenInicio };
