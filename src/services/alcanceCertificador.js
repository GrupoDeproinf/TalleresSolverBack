// Alcance del certificador.
//
// Un certificador solo trabaja con los negocios que están esperando revisión
// en su zona (el `estado` de SU ficha, que asigna el administrador en el
// panel). No ve ni toca la cartera: ni aprobados, ni rechazados, ni vencidos.
// La única excepción es el negocio que él mismo aprobó: puede guardarle
// servicios (la app se lo ofrece justo al aprobar), y nada más: ni editar su
// ficha, ni borrarlo, ni registrarle pagos.
const { db } = require('../firebase');

const ESTATUS_POR_CERTIFICAR = ['En espera por aprobación', 'En espera de documentos'];
const esCertificador = (sesion) => !!sesion && sesion.rol === 'Certificador';

/** {zonas, nombre} a partir del documento de la ficha del certificador. */
const zonasDeFicha = (d) => {
  const ficha = d.exists ? d.data() || {} : {};
  const crudo = Array.isArray(ficha.estado) ? ficha.estado : [ficha.estado];
  return {
    zonas: crudo.filter((e) => typeof e === 'string').map((e) => e.trim()).filter(Boolean),
    nombre: String(ficha.nombre || '').trim(),
  };
};
const zonasDelCertificador = async (sesion) =>
  zonasDeFicha(await db.collection('Usuarios').doc(String(sesion.uid)).get());

const enZona = (taller, zonas) =>
  !!taller && taller.typeUser === 'Taller' && typeof taller.estado === 'string' && zonas.includes(taller.estado.trim());

/** ¿Este negocio está por certificar y en una de esas zonas? (decidir y listar) */
const alAlcanceDelCertificador = (taller, zonas) =>
  enZona(taller, zonas) && ESTATUS_POR_CERTIFICAR.includes(taller.status);

/** ¿Lo aprobó este certificador y sigue en su zona? */
const aprobadoPorEl = (taller, zonas, sesion) =>
  enZona(taller, zonas) && taller.status === 'Aprobado' && !!sesion && taller.certificador_key === sesion.uid;

/**
 * Para el control de acceso: null si el certificador puede escribir sobre la
 * cuenta `uid`, o el motivo del rechazo. Lee su ficha y la del negocio.
 * `aprobadoPropio`: la ruta admite también el negocio que él mismo aprobó.
 */
const motivoFueraDeAlcance = async (sesion, uid, { aprobadoPropio = false } = {}) => {
  try {
    const { zonas } = await zonasDelCertificador(sesion);
    if (!zonas.length) return 'Certificador sin zona asignada';
    const d = await db.collection('Usuarios').doc(String(uid)).get();
    const taller = d.exists ? d.data() || {} : null;
    if (taller && alAlcanceDelCertificador(taller, zonas)) return null;
    if (taller && aprobadoPropio && aprobadoPorEl(taller, zonas, sesion)) return null;
    return 'Negocio fuera del alcance del certificador';
  } catch (e) {
    return 'No se pudo verificar el alcance del certificador';
  }
};

module.exports = {
  ESTATUS_POR_CERTIFICAR,
  esCertificador,
  zonasDeFicha,
  zonasDelCertificador,
  alAlcanceDelCertificador,
  aprobadoPorEl,
  motivoFueraDeAlcance,
};
