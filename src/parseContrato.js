// Extrae los datos relevantes del texto del "Contrato de Obra Publica" (PDF de texto).

function clean(s) {
  return s.replace(/\s+/g, ' ').trim();
}

function parseContrato(text) {
  const t = text.replace(/\r/g, '');
  const flat = clean(t);

  const errors = [];
  const data = {};

  // Numero de contrato: MSPS.GINF-COND.TER-00023-2403-2026 (formato flexible con . o -).
  // El codigo de 2 a 6 letras (TER, BAS, PAV, etc.) depende del tipo de obra, asi que no
  // se fija a un valor unico - se toma el que traiga el documento.
  const mNum = flat.match(/MSPS\.GINF-COND[.\-]([A-ZÁÉÍÓÚÑ]{2,6})-(\d{4,5}-\d{3,4}-\d{4})/i);
  if (mNum) {
    const codigo = mNum[1].toUpperCase();
    data.numero_contrato = `MSPS.GINF-COND.${codigo}-${mNum[2]}`;
    data.numero_contrato_sufijo = mNum[2];
    data.numero_contrato_prefijo = `MSPS.GINF-COND.${codigo}-`;
  } else {
    errors.push('No se encontro el numero de contrato (MSPS.GINF-COND.XXX-...)');
  }

  // Nombre del proyecto: entre el numero de contrato (con su pie de pagina, que varia:
  // "Página 1 de 9", "1 / 8", o ninguno) y "Nosotros:". Se ancla en la posicion del numero
  // de contrato ya encontrado en vez de exigir un formato de pie de pagina especifico.
  if (mNum) {
    const afterNum = flat.slice(mNum.index + mNum[0].length);
    const idxNosotros = afterNum.search(/Nosotros:/i);
    if (idxNosotros !== -1) {
      let proyecto = afterNum.slice(0, idxNosotros);
      proyecto = proyecto.replace(/^\s*(?:Página\s*\d+\s*de\s*\d+|Pag\.?\s*\d+\s*de\s*\d+|\d+\s*\/\s*\d+)?\s*/i, '');
      data.nombre_proyecto = clean(proyecto).replace(/\.\s*$/, '');
    }
  }
  if (!data.nombre_proyecto) {
    errors.push('No se encontro el nombre del proyecto antes de "Nosotros:"');
  }

  // Ubicacion (distrito / colonias) - dentro de UBICACION: "..." en la clausula PRIMERA.
  // La puntuacion antes de "de acuerdo" varia entre plantillas (";", "., ", o ninguna).
  const mUbi = flat.match(/UBICACION:\s*([A-ZÁÉÍÓÚÑ0-9:,\s\/.]+?)\s*[;.,]*\s*de acuerdo/i);
  if (mUbi) {
    data.ubicacion = clean(mUbi[1]);
  } else {
    errors.push('No se encontro la UBICACION en la clausula PRIMERA');
  }

  // Alcalde
  const mAlcalde = flat.match(/Nosotros:\s*([A-ZÁÉÍÓÚÑ\s]+?),\s*hondureñ[oa]/i);
  if (mAlcalde) data.alcalde_nombre = clean(mAlcalde[1]);

  // Contratista (persona natural) + empresa. "el/la señor(a)" cubre ambos generos.
  const mContratista = flat.match(/y\s+(?:el|la)\s+señor(?:a)?\s*(?:\(a\))?\s*:?\s*([A-ZÁÉÍÓÚÑ\s]+?)\s*,\s*mayor de edad/i);
  if (mContratista) {
    data.contratista_nombre = clean(mContratista[1]);
    data.contratista_nombre_tc = toTitleCase(data.contratista_nombre);
  } else {
    errors.push('No se encontro el nombre del contratista ("y el/la señor(a) ...")');
  }

  // El termino varia segun la plantilla: "empresa mercantil" o "Sociedad Mercantil",
  // y el nombre puede ir entre parentesis seguido de "constituida" o sin ellos
  // seguido de datos de RTN antes de "constituida"
  const mEmpresa = flat.match(/(?:empresa|sociedad) mercantil denominada:\s*(?:\(([A-ZÁÉÍÓÚÑ0-9\s.]+?)\)|([A-ZÁÉÍÓÚÑ0-9\s.,]+?)\s*,?\s*(?:con RTN|con Registro Tributario|constituida))/i);
  if (mEmpresa) {
    data.empresa_nombre = clean(mEmpresa[1] || mEmpresa[2]);
  } else {
    errors.push('No se encontro el nombre de la empresa contratista');
  }

  // Monto del contrato: L.1,276,700.00
  // No se ancla al numero de clausula ("CUARTA") porque puede variar entre plantillas;
  // el encabezado "MONTO DEL CONTRATO" es el punto estable.
  const mMonto = flat.match(/MONTO DEL CONTRATO[\s\S]{0,500}?\(?\s*L\.?\s*([\d,]+\.\d{2})\)?/i);
  if (mMonto) {
    data.monto_contrato = Number(mMonto[1].replace(/,/g, ''));
  } else {
    errors.push('No se encontro el monto del contrato (clausula MONTO DEL CONTRATO)');
  }

  // Plazo en dias. No se asume un numero de dias especifico (p.ej. "TREINTA"): se busca el
  // valor numerico entre parentesis que acompaña a "DIAS CALENDARIO".
  const mPlazo = flat.match(/plazo de ejecuci[oó]n del presente contrato ser[aá] de[^(]*\((\d+)\)\s*D[IÍ]AS CALENDARIO/i)
    || flat.match(/PLAZO[\s\S]{0,200}?\((\d+)\)\s*D[IÍ]AS CALENDARIO/i);
  if (mPlazo) {
    data.plazo_dias = Number(mPlazo[1]);
  } else {
    errors.push('No se encontro el plazo en dias (clausula PLAZO)');
  }

  // Multa diaria %
  const mMulta = flat.match(/multa diaria equivalente al[^(]*\(([\d.]+)%\)/i);
  if (mMulta) data.multa_diaria_pct = Number(mMulta[1]);

  // Garantia de cumplimiento %. No se asume "QUINCE" (15%): se ancla en la frase estable
  // "Garantía de cumplimiento del contrato" y se toma el porcentaje entre parentesis.
  const mGarantia = flat.match(/Garant[ií]a de cumplimiento del contrato[\s\S]{0,150}?\((\d+)%\)/i);
  if (mGarantia) data.garantia_pct = Number(mGarantia[1]);

  // Longitud aproximada en KM -> metros. El numero puede llevar decimales y la unidad
  // puede abreviarse "KM" o escribirse completa "KILOMETROS"
  const mKm = flat.match(/LONG\.?\s*APROX\.?\s*(\d+(?:\.\d+)?)\s*(?:KM|KILOMETROS?)/i);
  if (mKm) data.total_metros = Number(mKm[1]) * 1000;

  // Proyectos por area (bacheo, sello, etc.): "ÁREA APROX. 1,000.00 METROS CUADRADOS" -> 1000 m².
  if (data.total_metros == null) {
    const mArea = flat.match(/[ÁA]REA\s*APROX\.?\s*([\d,]+(?:\.\d+)?)\s*(?:METROS?\s*CUADRADOS?|M2|M²|MTS?2)/i);
    if (mArea) data.total_metros = Number(mArea[1].replace(/,/g, ''));
  }

  // Fecha de firma: "a los cuatro (04) dias del mes de mayo del año dos mil veintiseis (2026)"
  const mFirma = flat.match(/a los\s+\S+\s*\((\d{1,2})\)\s*días?\s*del mes de\s+([a-záéíóú]+)\s*del año[^(]*\((\d{4})\)/i);
  if (mFirma) {
    data.fecha_firma_contrato = `${mFirma[1]} de ${capitalize(mFirma[2])} de ${mFirma[3]}`;
  }

  return { data, errors };
}

function toTitleCase(str) {
  return str
    .toLowerCase()
    .split(' ')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

function capitalize(str) {
  return str ? str[0].toUpperCase() + str.slice(1).toLowerCase() : str;
}

module.exports = { parseContrato };
