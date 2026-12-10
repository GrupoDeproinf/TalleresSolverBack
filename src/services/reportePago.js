// Reporte de pago sin duplicados (U6 de la auditoría del 7 dic 2026).
//
// La app (1.4.16+) manda `id_intento`: un identificador que crea al empezar
// un reporte y reutiliza si vuelve a enviarlo (por ejemplo, tras quedarse sin
// respuesta). El reporte se guarda con un id derivado de ese intento, así que
// repetirlo nunca crea otro, pase el tiempo que pase y esté como esté el
// reporte. Si el mismo intento llega con datos distintos (el usuario los
// cambió tras un corte), se responde 409: ya está registrado con los datos
// originales. Dos pagos distintos traen intentos distintos.
// Las versiones anteriores de la app no lo mandan y siguen con la regla de
// antes (misma referencia por aprobar, o igual en los últimos 2 minutos).
const crypto = require('crypto');

const FORMATO = /^[A-Za-z0-9_-]{8,64}$/;

/** El intento recibido, o null si no viene o no tiene un formato seguro. */
const intentoDe = (v) => (typeof v === 'string' && FORMATO.test(v) ? v : null);

/** Id del documento en Subscripciones para un taller y un intento. */
const idDocumento = (uidTaller, intento) => `pago_${String(uidTaller)}_${intento}`;

/** ¿El error de Firestore es «ya existe» (create sobre un id usado)? */
const yaExiste = (e) => !!e && (e.code === 6 || e.code === 'already-exists' || /already exists/i.test(String(e.message || '')));

const txt = (v) => (v == null ? '' : String(v).trim());

/**
 * Huella de los datos que identifican el pago (método, referencia, monto,
 * fecha, plan y comprobante). Mismo intento + misma huella = reenvío;
 * misma intento + otra huella = el usuario cambió los datos.
 */
const huellaDe = (b) => {
  const base = b || {};
  const partes = [
    txt(base.paymentMethod),
    txt(base.cod_ref),
    txt(base.montoPago),
    txt(base.date),
    txt(base.nombre),
    crypto.createHash('sha256').update(txt(base.base64)).digest('hex'),
  ];
  return crypto.createHash('sha256').update(JSON.stringify(partes)).digest('hex');
};

module.exports = { intentoDe, idDocumento, yaExiste, huellaDe };
