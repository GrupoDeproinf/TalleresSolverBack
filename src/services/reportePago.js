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
  // La moneda entra solo si la app la manda (1.4.16+): la huella de los
  // reportes de versiones anteriores no cambia.
  if (txt(base.monedaPago)) partes.push(txt(base.monedaPago).toUpperCase());
  return crypto.createHash('sha256').update(JSON.stringify(partes)).digest('hex');
};

// ── Moneda del monto reportado (decisión del 10 dic 2026) ──
// En efectivo el negocio elige $ o Bs. Transferencia y Pago Móvil son en Bs;
// Zelle y lo demás, en $. Las versiones anteriores no mandan `monedaPago`.
const MONEDAS = new Set(['USD', 'VES']);
const EN_BOLIVARES = new Set(['transferencia', 'pago móvil', 'pago movil']);
const monedaDe = (b) => {
  const base = b || {};
  const pedida = txt(base.monedaPago).toUpperCase();
  if (MONEDAS.has(pedida)) return pedida;
  return EN_BOLIVARES.has(txt(base.paymentMethod).toLowerCase()) ? 'VES' : 'USD';
};

// ── U2: reportar un pago no quita el plan vigente ni apaga los servicios ──
// (auditoría del 7 dic 2026). El pago queda «Por Aprobar» en Subscripciones
// y el negocio lo ve en `pago_pendiente`; su plan sigue igual hasta que el
// panel lo valide (el plan nuevo empieza al aprobar).

/** Milisegundos de un Timestamp de Firestore, {_seconds}, Date o texto; NaN si no hay. */
const msDe = (v) => {
  if (!v) return NaN;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v.toDate === 'function') return v.toDate().getTime();
  if (typeof v._seconds === 'number') return v._seconds * 1000;
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  const n = new Date(v).getTime();
  return Number.isFinite(n) ? n : NaN;
};

/**
 * ¿El plan actual del negocio está vigente? Aprobado y con fecha de fin
 * futura, o aprobado y esperando arrancar (plan gratis de un negocio que aún
 * no se aprueba: `pendiente_inicio`).
 */
const planVigente = (sub, ahora = Date.now()) => {
  if (!sub || typeof sub !== 'object' || sub.status !== 'Aprobado') return false;
  if (sub.pendiente_inicio === true) return true;
  const fin = msDe(sub.fecha_fin);
  return Number.isFinite(fin) && fin > ahora;
};

/**
 * Copia del pago que se pone como plan actual cuando el negocio NO tiene uno
 * vigente (como antes), con el id del pago y sin los datos del comprobante
 * (cédula, teléfono, referencia): el plan actual se ve desde otros perfiles.
 */
const copiaParaPlanActual = (pago, uidPago) => {
  const { comprobante_pago, huella_reporte, ...resto } = pago || {};
  return { ...resto, uid: uidPago };
};

/** Lo que el negocio ve de su pago en revisión (sin datos personales). */
const resumenPendiente = (pago, uidPago) => ({
  uid: uidPago,
  nombre: (pago && pago.nombre) || '',
  metodo: (pago && pago.comprobante_pago && pago.comprobante_pago.metodo) || '',
  fecha_registro: (pago && pago.fecha_registro) || null,
});

module.exports = {
  monedaDe,
  intentoDe, idDocumento, yaExiste, huellaDe, msDe, planVigente, copiaParaPlanActual, resumenPendiente };
