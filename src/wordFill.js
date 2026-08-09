const fs = require('fs');
const PizZip = require('pizzip');
const Docxtemplater = require('docxtemplater');

// docxtemplater solo llama a nullGetter para tags null/undefined, no para '' (que es
// un valor resuelto valido). Para que un campo vacio tambien se marque como pendiente,
// se reemplaza aqui antes de renderizar (solo valores planos de primer nivel).
function withPendienteFallback(data) {
  const out = { ...data };
  Object.keys(out).forEach((k) => {
    if (out[k] === '') out[k] = '[PENDIENTE]';
  });
  return out;
}

/**
 * Carga una plantilla .docx con tokens {{clave}}, los reemplaza usando `data`
 * y guarda el resultado en `outPath`. El formato original (fuentes, tamanos,
 * negritas, logos) se preserva porque docxtemplater solo sustituye el texto
 * dentro de cada "run" existente.
 */
function fillWordTemplate(templatePath, data, outPath) {
  const content = fs.readFileSync(templatePath, 'binary');
  const zip = new PizZip(content);
  const doc = new Docxtemplater(zip, {
    paragraphLoop: true,
    linebreaks: true,
    delimiters: { start: '{{', end: '}}' },
    // Mismo marcador que usa el resto de la app para datos que el usuario debe
    // completar a mano, para que sea consistente en todo el expediente.
    nullGetter: () => '[PENDIENTE]',
  });

  doc.render(withPendienteFallback(data));

  const buf = doc.getZip().generate({ type: 'nodebuffer' });
  fs.writeFileSync(outPath, buf);
  return outPath;
}

module.exports = { fillWordTemplate };
