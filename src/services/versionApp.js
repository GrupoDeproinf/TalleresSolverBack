// Versión mínima y recomendada de la app (requerimiento «General 1»).
//
//   GET /api/usuarios/versionApp   (pública: la app la pide antes de entrar)
//   → 200 { android: {minima, recomendada, url}, ios: {minima, recomendada, url} }
//
// Las versiones se ponen a mano en Firestore, documento Configuracion/versionApp:
//   minima_android, minima_ios         → por debajo, la app pide actualizar y no deja seguir
//   recomendada_android, recomendada_ios → por debajo, la app lo sugiere una vez por versión
// Texto tipo "1.4.15". Si el documento o un campo no existe, o no es una
// versión válida, va null y la app no avisa nada. Si la lectura falla, igual:
// nunca se bloquea a nadie por un fallo del servidor, ni se sigue aplicando
// una configuración vieja más de 5 minutos.
const { db } = require('../firebase');

const TIENDA = {
  android: 'https://play.google.com/store/apps/details?id=com.solvers.app',
  ios: 'https://apps.apple.com/app/id6745827057',
};
const CACHE_MS = 5 * 60 * 1000;

/** "1.4.15" → "1.4.15"; cualquier otra cosa → null. Función pura. */
const versionValida = (v) => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return /^\d{1,4}(\.\d{1,4}){0,3}$/.test(t) ? t : null;
};

/** Respuesta a partir del documento (o de nada). Función pura. */
const armarRespuesta = (datos) => {
  const d = datos && typeof datos === 'object' ? datos : {};
  return {
    android: { minima: versionValida(d.minima_android), recomendada: versionValida(d.recomendada_android), url: TIENDA.android },
    ios: { minima: versionValida(d.minima_ios), recomendada: versionValida(d.recomendada_ios), url: TIENDA.ios },
  };
};

let cache = null;
let cacheHasta = 0;

const versionApp = async (req, res) => {
  const ahora = Date.now();
  if (!cache || ahora >= cacheHasta) {
    try {
      const snap = await db.collection('Configuracion').doc('versionApp').get();
      cache = armarRespuesta(snap.exists ? snap.data() : null);
      cacheHasta = ahora + CACHE_MS;
    } catch (e) {
      console.error('versionApp:', e && e.message);
      // Sin datos frescos no se exige nada (una mínima vieja podría haberse
      // retirado). Se vuelve a intentar en la próxima petición.
      cache = null;
      cacheHasta = 0;
      res.set('Cache-Control', 'no-store');
      return res.status(200).json(armarRespuesta(null));
    }
  }
  res.set('Cache-Control', 'public, max-age=300');
  return res.status(200).json(cache);
};

const reiniciarCacheVersion = () => {
  cache = null;
  cacheHasta = 0;
};

module.exports = { versionApp, versionValida, armarRespuesta, reiniciarCacheVersion, TIENDA };
