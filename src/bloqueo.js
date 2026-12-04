// Bloqueo total de la aplicacion por falta de pago.
// Mientras este activo, TODA peticion (pagina, archivos, /api/parse, /api/generate) recibe el
// aviso en vez de la app. El registro de accesos ([REQ] y /admin/accesos) sigue funcionando
// porque se monta ANTES de este middleware en server.js.
//
// Para desbloquear: poner APP_BLOQUEADA=false en Render (Environment) o cambiar el default aqui.

const BLOQUEADA = String(process.env.APP_BLOQUEADA ?? 'true').toLowerCase() !== 'false';
const MENSAJE = 'NO SE HA PAGADO DOS MESES DE SERVICIO';

const HTML = `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Servicio suspendido</title>
<style>
  html,body{margin:0;height:100%}
  body{display:flex;align-items:center;justify-content:center;background:#b00020;
       font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#fff;text-align:center}
  .box{padding:5vw;max-width:1100px}
  h1{font-size:clamp(2.2rem,7vw,5.5rem);line-height:1.1;margin:0 0 .4em;font-weight:900;letter-spacing:.02em}
  p{font-size:clamp(1rem,2.5vw,1.6rem);margin:0;opacity:.9}
</style></head>
<body><div class="box">
  <h1>${MENSAJE}</h1>
  <p>Servicio suspendido</p>
</div></body></html>`;

function bloqueo(req, res, next) {
  if (!BLOQUEADA) return next();
  res.set('Cache-Control', 'no-store');
  // Las llamadas de la app (fetch a /api/...) reciben JSON con el mismo mensaje.
  if (req.path.startsWith('/api/')) {
    return res.status(503).json({ error: MENSAJE });
  }
  return res.status(503).type('html').send(HTML);
}

module.exports = { bloqueo, BLOQUEADA };
