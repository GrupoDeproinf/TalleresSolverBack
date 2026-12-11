// Privacidad del conductor en las solicitudes abiertas (decisión del dueño,
// 10 dic 2026). Antes, cada taller recibía de TODAS las solicitudes abiertas
// de su categoría el teléfono, el nombre completo y la ubicación exacta del
// conductor, aunque estuviera lejos y no hubiera cotizado. Ahora, hasta que
// el conductor acepta su propuesta, el taller ve el nombre de pila y la zona
// (coordenadas redondeadas a 2 decimales, unos 1,1 km); al aceptar, la
// ubicación exacta. Funciones puras.

const CAMPOS_PRIVADOS = ['phone_usuario', 'telefono_usuario', 'telefono', 'email_usuario', 'correo_usuario'];

/** Coordenada redondeada a 2 decimales; deja tal cual lo que no sea número. */
const redondearCoord = (v) => {
  if (v === '' || v == null) return v;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : v;
};

const primerNombre = (nombre) => String(nombre || '').trim().split(/\s+/)[0] || '';

/** Lo que un taller ve de una solicitud que aún no le adjudicaron. */
const vistaParaTaller = (sol) => {
  const copia = { ...(sol || {}) };
  CAMPOS_PRIVADOS.forEach((k) => delete copia[k]);
  if ('nombre_usuario' in copia) copia.nombre_usuario = primerNombre(copia.nombre_usuario);
  if ('latitude' in copia) copia.latitude = redondearCoord(copia.latitude);
  if ('longitude' in copia) copia.longitude = redondearCoord(copia.longitude);
  copia.ubicacion_aproximada = true;
  return copia;
};

/**
 * Cuerpo de un presupuesto antes de guardarlo: la app copia en él la
 * solicitud que vio; no se guarda el contacto del conductor ni el punto exacto.
 */
const limpiarCuerpoPropuesta = (body) => {
  const b = { ...(body || {}) };
  CAMPOS_PRIVADOS.forEach((k) => delete b[k]);
  if ('latitude' in b) b.latitude = redondearCoord(b.latitude);
  if ('longitude' in b) b.longitude = redondearCoord(b.longitude);
  delete b.ubicacion_aproximada;
  return b;
};

/** ¿La propuesta ya fue aceptada por el conductor? */
const estaAceptada = (status) => String(status || '').trim().toLowerCase().startsWith('aceptad');

/**
 * ¿El conductor ya le adjudicó la solicitud a ESTE taller? Lo dice la
 * solicitud (solo el conductor o el personal la marcan «Aceptada» /
 * «Inspección aceptada» y ponen su uid_taller), no lo que diga la propuesta.
 */
// Los únicos que pone updatePropuesta al aceptar (lista cerrada, no «contiene»).
const ESTADOS_ADJUDICADA = new Set(['aceptada', 'inspección aceptada', 'inspeccion aceptada']);
const adjudicadaA = (sol, uidTaller) => {
  const t = String(uidTaller || '').trim();
  return !!sol && !!t && String(sol.uid_taller || '').trim() === t
    && ESTADOS_ADJUDICADA.has(String(sol.status || '').trim().toLowerCase());
};

module.exports = { CAMPOS_PRIVADOS, redondearCoord, primerNombre, vistaParaTaller, limpiarCuerpoPropuesta, estaAceptada, adjudicadaA };
