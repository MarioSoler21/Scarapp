// Registro de peticiones: una linea JSON por peticion con el prefijo "[REQ]" (para filtrar en
// los logs de Render) + una cache en memoria con los ultimos accesos, visible en /admin/accesos.
// Nunca se registran cuerpos, query strings, cookies, tokens ni encabezados de autorizacion.
//
// OJO: la cache vive en la memoria del proceso. Se pierde cuando la app se reinicia, se
// redespliega o (en Render Free) se duerme por inactividad. Los logs [REQ] de Render si quedan.

const crypto = require('crypto');

const STATIC_EXT_RE = /\.(css|js|mjs|map|png|jpe?g|gif|webp|svg|ico|bmp|woff2?|ttf|otf|eot|txt|webmanifest)$/i;
const ADMIN_PATH = '/admin/accesos';
const IGNORED_PATHS = new Set(['/favicon.ico', '/health', '/healthz', '/api/health', '/ping', '/status', ADMIN_PATH]);
const UA_MAX = 200;
const CACHE_MAX = Number(process.env.ACCESS_LOG_MAX) || 1000;

const cache = []; // ultimos CACHE_MAX registros, el mas reciente al final
const startedAt = new Date().toISOString();

function shouldIgnore(pathname) {
  return IGNORED_PATHS.has(pathname) || STATIC_EXT_RE.test(pathname);
}

// En Render la app esta detras de un proxy: la IP real es el primer valor de x-forwarded-for.
// (Con `trust proxy` activado, req.ip ya es ese mismo valor; se lee explicito por claridad.)
function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) {
    const first = String(xff).split(',')[0].trim();
    if (first) return first;
  }
  return req.ip || (req.socket && req.socket.remoteAddress) || null;
}

// La app no tiene login/sesion, asi que hoy siempre es null. Si algun dia se agrega,
// basta con exponer el id del usuario en req.user.id.
function userId(req) {
  return (req.user && req.user.id != null) ? String(req.user.id) : null;
}

function remember(entry) {
  cache.push(entry);
  if (cache.length > CACHE_MAX) cache.splice(0, cache.length - CACHE_MAX);
}

function requestLogger(req, res, next) {
  const pathname = (req.originalUrl || req.url || '').split('?')[0];
  if (shouldIgnore(pathname)) return next();

  const start = process.hrtime.bigint();
  res.on('finish', () => {
    try {
      const entry = {
        ts: new Date().toISOString(),
        method: req.method,
        path: pathname,
        status: res.statusCode,
        duration_ms: Math.round(Number(process.hrtime.bigint() - start) / 1e6),
        ip: clientIp(req),
        user_agent: String(req.headers['user-agent'] || '').slice(0, UA_MAX) || null,
        user_id: userId(req),
      };
      console.log(`[REQ] ${JSON.stringify(entry)}`);
      remember(entry);
    } catch (e) {
      console.error('[REQ] Error registrando peticion:', e.message);
    }
  });
  return next();
}

// --- Pagina /admin/accesos (protegida con ADMIN_TOKEN) ---

function tokenOk(given) {
  const expected = process.env.ADMIN_TOKEN;
  if (!expected || !given) return false;
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function countBy(list, key) {
  const m = new Map();
  list.forEach((e) => m.set(e[key], (m.get(e[key]) || 0) + 1));
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

function resumen() {
  const porIp = countBy(cache, 'ip');
  return {
    desde: startedAt,
    total: cache.length,
    capacidad: CACHE_MAX,
    ips_unicas: porIp.length,
    // "/" = alguien abrio la app; /api/parse = subio PDFs; /api/generate = genero un expediente
    por_ruta: Object.fromEntries(countBy(cache, 'path')),
    por_ip: porIp.map(([ip, n]) => {
      const ult = [...cache].reverse().find((e) => e.ip === ip);
      return { ip, peticiones: n, ultima: ult.ts, user_agent: ult.user_agent };
    }),
  };
}

function accessLogView(req, res) {
  // Si no hay ADMIN_TOKEN configurado la pagina no existe (evita exponer IPs por accidente).
  if (!process.env.ADMIN_TOKEN) return res.status(404).send('Not found');
  const given = req.get('x-admin-token') || req.query.token;
  if (!tokenOk(given)) return res.status(401).send('No autorizado');

  res.set('Cache-Control', 'no-store');
  const data = resumen();
  if (req.query.formato === 'json') return res.json({ ...data, registros: [...cache].reverse() });

  const filasIp = data.por_ip.map((r) => `<tr><td>${esc(r.ip)}</td><td>${r.peticiones}</td><td>${esc(r.ultima)}</td><td>${esc(r.user_agent)}</td></tr>`).join('');
  const filasReg = [...cache].reverse().map((e) => `<tr><td>${esc(e.ts)}</td><td>${esc(e.method)}</td><td>${esc(e.path)}</td><td>${e.status}</td><td>${e.duration_ms}</td><td>${esc(e.ip)}</td><td>${esc(e.user_agent)}</td></tr>`).join('');
  const rutas = Object.entries(data.por_ruta).map(([p, n]) => `<li><code>${esc(p)}</code>: ${n}</li>`).join('');

  res.type('html').send(`<!DOCTYPE html><html lang="es"><head><meta charset="utf-8">
<meta name="robots" content="noindex"><title>Accesos</title>
<style>body{font-family:system-ui,sans-serif;margin:24px;color:#222}table{border-collapse:collapse;width:100%;margin-bottom:28px;font-size:13px}
th,td{border:1px solid #ddd;padding:4px 8px;text-align:left;vertical-align:top}th{background:#f3f3f3}.nota{color:#666;font-size:13px}</style></head><body>
<h1>Accesos al Generador de Expedientes</h1>
<p class="nota">Registrados desde <b>${esc(data.desde)}</b> (ultimo reinicio de la app). Se guardan los ultimos ${data.capacidad}; se borran si la app se reinicia o se duerme.</p>
<p><b>${data.total}</b> peticiones de <b>${data.ips_unicas}</b> IPs distintas.</p>
<ul>${rutas}</ul>
<h2>Por IP</h2><table><tr><th>IP</th><th>Peticiones</th><th>Ultima</th><th>Navegador (user-agent)</th></tr>${filasIp}</table>
<h2>Todas (mas reciente primero)</h2><table><tr><th>Fecha (UTC)</th><th>Metodo</th><th>Ruta</th><th>Status</th><th>ms</th><th>IP</th><th>User-agent</th></tr>${filasReg}</table>
</body></html>`);
}

module.exports = { requestLogger, accessLogView, ADMIN_PATH };
