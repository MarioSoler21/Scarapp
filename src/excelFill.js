const ExcelJS = require('exceljs');

const TOKEN_RE = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

// Mismo marcador que usa el resto de la app para datos que el usuario debe completar
// a mano (numero de reserva, memorandos, etc.), para que sea consistente en todo el
// expediente sin importar si el dato faltante viene del PDF o de un campo manual.
const PENDIENTE = '[PENDIENTE]';

function resolveToken(data, key) {
  if (Object.prototype.hasOwnProperty.call(data, key)) {
    const v = data[key];
    // undefined/null/'' indica un dato que debio resolverse (del PDF o del formulario)
    // y no llego: se deja visible en vez de blanquear en silencio.
    return v === undefined || v === null || v === '' ? PENDIENTE : String(v);
  }
  return `{{${key}}}`; // el token no existe en absoluto: probable bug de plantilla/codigo, se deja crudo para detectarlo
}

function replaceInString(str, data) {
  return str.replace(TOKEN_RE, (_, key) => resolveToken(data, key));
}

// Si la celda es EXACTAMENTE un solo token (ej "{{monto_contrato}}") y el valor
// resuelto es numerico, se conserva como numero (para que Excel lo trate como celda numerica).
function isSoleNumericToken(str, data) {
  const m = str.match(/^\{\{\s*([a-zA-Z0-9_]+)\s*\}\}$/);
  if (!m) return null;
  const v = data[m[1]];
  if (typeof v === 'number') return v;
  return null;
}

function fillCellValue(value, data) {
  if (value == null) return value;

  if (typeof value === 'string') {
    if (!value.includes('{{')) return value;
    const numeric = isSoleNumericToken(value, data);
    if (numeric !== null) return numeric;
    return replaceInString(value, data);
  }

  // Rich text: { richText: [{text, font}, ...] }
  if (typeof value === 'object' && Array.isArray(value.richText)) {
    return {
      richText: value.richText.map((run) => ({
        ...run,
        text: typeof run.text === 'string' ? replaceInString(run.text, data) : run.text,
      })),
    };
  }

  return value;
}

/**
 * Carga una plantilla .xlsx, reemplaza los tokens {{clave}} en todas las celdas
 * de todas las hojas usando `data`, y la guarda en `outPath`.
 * Los estilos, imagenes y merges originales se preservan intactos porque solo
 * se toca la propiedad `value` de cada celda.
 * Si `data._trimRowBlocks` viene definido, se recortan esos bloques de filas de
 * "capacidad fija" a lo realmente usado (ver `trimListRows`).
 */
async function fillExcelTemplate(templatePath, data, outPath) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(templatePath);

  workbook.eachSheet((sheet) => {
    sheet.eachRow({ includeEmpty: false }, (row) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        const newVal = fillCellValue(cell.value, data);
        if (newVal !== cell.value) {
          cell.value = newVal;
        }
      });
    });
  });

  const sheet = workbook.worksheets[0];
  const blocks = [...(data._trimRowBlocks || [])]
    .sort((a, b) => Math.max(...b.rowNumbers) - Math.max(...a.rowNumbers));
  blocks.forEach(({ rowNumbers, keep }) => {
    trimListRows(sheet, rowNumbers, keep);
  });

  await workbook.xlsx.writeFile(outPath);
  return outPath;
}

/**
 * Igual que fillExcelTemplate, pero permite usar un conjunto de datos distinto
 * por cada hoja (en el orden en que aparecen en el libro). Cada hoja recibe
 * `commonData` combinado con `perSheetData[i]`.
 */
async function fillExcelTemplateMultiSheet(templatePath, commonData, perSheetData, outPath, opts = {}) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(templatePath);

  const sheets = workbook.worksheets;
  sheets.forEach((sheet, i) => {
    const data = { ...commonData, ...(perSheetData[i] || {}) };
    sheet.eachRow({ includeEmpty: false }, (row) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        const newVal = fillCellValue(cell.value, data);
        if (newVal !== cell.value) {
          cell.value = newVal;
        }
      });
    });

    // Bloques de filas de "capacidad fija" dentro de esta hoja (ej. hasta 6 filas
    // de actividades ya construidas en la plantilla): se recortan a lo realmente usado.
    // Se procesan de abajo hacia arriba: recortar un bloque de mas arriba primero
    // correria las filas de los bloques siguientes e invalidaria sus numeros de fila.
    const blocks = [...(data._trimRowBlocks || [])]
      .sort((a, b) => Math.max(...b.rowNumbers) - Math.max(...a.rowNumbers));
    blocks.forEach(({ rowNumbers, keep }) => {
      trimListRows(sheet, rowNumbers, keep);
    });
  });

  // Plantillas de "capacidad fija" (mas hojas de las que este proyecto necesita):
  // se descartan las hojas sobrantes despues de llenar, en vez de generarlas vacias.
  if (opts.keepSheets != null) {
    const names = sheets.map((s) => s.name);
    trimSheets(workbook, names, opts.keepSheets);
  }

  await workbook.xlsx.writeFile(outPath);
  return outPath;
}

function colLettersToNumber(letters) {
  let n = 0;
  for (let i = 0; i < letters.length; i += 1) {
    n = n * 26 + (letters.charCodeAt(i) - 64);
  }
  return n;
}

function parseMergeRange(range) {
  const m = range.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
  if (!m) return null;
  return {
    left: colLettersToNumber(m[1]),
    top: Number(m[2]),
    right: colLettersToNumber(m[3]),
    bottom: Number(m[4]),
  };
}

/**
 * Elimina filas sobrantes de un bloque de "capacidad fija" (ej. hasta 6 filas de
 * actividades ya construidas en la plantilla). Se borra de abajo hacia arriba para
 * que los numeros de fila restantes no se corran durante el proceso.
 * `rowNumbers` debe venir ordenado ascendente y representar TODAS las filas del bloque.
 *
 * `sheet.spliceRows` (exceljs) al borrar filas NO reubica ni limpia el registro interno de
 * celdas combinadas que quedan por debajo del punto de borrado: lo deja intacto apuntando a
 * las filas de ANTES del borrado, ya desalineado del contenido real (que si se corrio). Eso
 * deja, por ejemplo, el parrafo de "Descripcion del proyecto" (una sola celda combinada en
 * la plantilla) convertido en celdas sueltas que muestran el mismo texto repetido en cada
 * una. Por eso aqui se desarman esos merges ANTES de borrar (si no, el registro stale hace
 * que volver a combinarlos en su nueva posicion choque con "ya esta combinada") y se vuelven
 * a aplicar despues, con la fila ajustada segun cuantas filas se borraron.
 */
function trimListRows(sheet, rowNumbers, keepCount) {
  const toRemove = rowNumbers.slice(keepCount).sort((a, b) => b - a);
  if (!toRemove.length) return;

  const blockEnd = Math.max(...rowNumbers);
  const allMerges = sheet.model.merges.map(parseMergeRange).filter(Boolean);
  const mergesBelow = allMerges.filter((r) => r.top > blockEnd);
  // Merges propios de las filas que se van a borrar (ej. C30:K30 de una actividad no usada):
  // si se dejan, quedan "huerfanos" en el registro de exceljs y chocan con los merges que se
  // reubican hacia arriba ("Cannot merge already merged cells").
  const removeSet = new Set(toRemove);
  const mergesInRemoved = allMerges.filter((r) => r.top === r.bottom && removeSet.has(r.top));

  [...mergesBelow, ...mergesInRemoved].forEach(({ top, left, bottom, right }) => {
    sheet.unMergeCells(top, left, bottom, right);
  });

  toRemove.forEach((r) => sheet.spliceRows(r, 1));

  mergesBelow.forEach(({ top, left, bottom, right }) => {
    sheet.mergeCells(top - toRemove.length, left, bottom - toRemove.length, right);
  });
}

/** Elimina hojas sobrantes de un libro con "capacidad fija" de hojas (ej. hasta 8 periodos). */
function trimSheets(workbook, sheetNames, keepCount) {
  sheetNames.slice(keepCount).forEach((name) => workbook.removeWorksheet(name));
}

/** Inserta una imagen en una hoja de exceljs, anclada debajo de una celda dada (ej "B31"). */
function addImageBelowCell(workbook, sheet, imagePath, extension, anchorCellRef, widthPx, heightPx) {
  const imageId = workbook.addImage({ filename: imagePath, extension });
  const col = sheet.getColumn(anchorCellRef.col).number - 1;
  const row = anchorCellRef.row - 1;
  sheet.addImage(imageId, {
    tl: { col, row },
    ext: { width: widthPx, height: heightPx },
  });
}

// exceljs solo acepta estas 3 extensiones para imagenes incrustadas.
const EXCEL_IMAGE_TYPES = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif' };

function excelImageExtension(filePath) {
  const ext = filePath.split('.').pop().toLowerCase();
  return EXCEL_IMAGE_TYPES[ext] || 'png';
}

/**
 * Inserta una imagen en una hoja, ocupando exactamente el rango de celdas `tl`..`br`
 * (ambos {col, row} 0-indexados), igual que un "insertar imagen y ajustar al rango"
 * hecho a mano en Excel. Se usa para colocar fotos reales en los mismos espacios
 * donde las plantillas tenian fotos de ejemplo incrustadas.
 */
function addImageInRange(workbook, sheet, imagePath, tl, br) {
  const imageId = workbook.addImage({ filename: imagePath, extension: excelImageExtension(imagePath) });
  sheet.addImage(imageId, { tl, br, editAs: 'oneCell' });
}

module.exports = {
  fillExcelTemplate, fillExcelTemplateMultiSheet, addImageBelowCell, addImageInRange, trimListRows, trimSheets,
};
