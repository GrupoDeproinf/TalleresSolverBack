// Traza del envío de cada solicitud: a cuántos negocios podía llegar, cuántos
// tenían notificaciones activas y qué respondió Firebase a cada aviso.
//
// Por qué: de las solicitudes abiertas, la mayoría se cancelaba sin recibir
// propuestas y no había forma de saber si el aviso había salido. Antes el
// resultado de cada envío se descartaba.
//
// Se guarda en SolicitudesTraza/{id de la solicitud}, aparte de Solicitudes,
// para que no viaje en las respuestas que reciben el conductor o los negocios.
// Nunca se guardan los tokens de notificaciones.

const MAX_NEGOCIOS = 20;

const tieneToken = (t) => !!t && typeof t.token === 'string' && t.token.trim() !== '';
const km = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

/**
 * Arma el documento de la traza. Función pura.
 *   tipo: 'abierta' | 'directa'
 *   resultados: [{ uid, aceptado: boolean, codigo?: string }] de los avisos enviados
 */
const armarTraza = ({
  tipo,
  conUbicacion,
  radioKm,
  enCategoria,
  enRadio,
  candidatos = [],
  resultados = [],
  fecha,
}) => {
  const porUid = new Map(resultados.map((r) => [String(r.uid), r]));
  const errores = {};
  const negocios = candidatos.slice(0, MAX_NEGOCIOS).map((t) => {
    const r = porUid.get(String(t.uid_taller));
    let aviso = 'sin_notificaciones';
    if (r) aviso = r.aceptado ? 'aceptado' : 'rechazado';
    return {
      uid: String(t.uid_taller || ''),
      nombre: String(t.nombre || '').slice(0, 60),
      km: km(t.kmDistance),
      aviso,
      ...(r && !r.aceptado && r.codigo ? { codigo: String(r.codigo).slice(0, 80) } : {}),
    };
  });
  resultados.forEach((r) => {
    if (r.aceptado) return;
    const c = String(r.codigo || 'desconocido').slice(0, 80);
    errores[c] = (errores[c] || 0) + 1;
  });
  const conToken = candidatos.filter(tieneToken).length;
  const aceptados = resultados.filter((r) => r.aceptado).length;
  return {
    tipo,
    fecha,
    conductor_con_ubicacion: !!conUbicacion,
    radio_km: radioKm == null ? null : radioKm,
    // Negocios aprobados y con plan vigente de esa categoría, sin mirar distancia.
    negocios_en_categoria: enCategoria == null ? null : enCategoria,
    // De esos, los que están dentro del radio (el aviso va a los 10 más cercanos).
    negocios_en_radio: enRadio == null ? null : enRadio,
    candidatos: candidatos.length,
    con_notificaciones: conToken,
    sin_notificaciones: candidatos.length - conToken,
    avisos_aceptados: aceptados,
    avisos_rechazados: resultados.length - aceptados,
    errores,
    negocios,
  };
};

/** Guarda la traza. Nunca lanza: una traza fallida no debe tumbar la solicitud. */
const guardarTraza = async (db, solicitudId, traza) => {
  try {
    await db.collection('SolicitudesTraza').doc(String(solicitudId)).set(traza);
    return true;
  } catch (e) {
    console.warn('[traza] no se pudo guardar la traza de la solicitud', solicitudId, e && e.message);
    return false;
  }
};

module.exports = { armarTraza, guardarTraza, tieneToken };
