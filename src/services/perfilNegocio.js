// Personas naturales y servicio a domicilio (requerimientos «Negocios 2 y 3»).
//
// Ficha del negocio (Usuarios):
//   tipo_persona  'juridica' | 'natural'            (sin dato: juridica)
//   modalidad     'local' | 'domicilio' | 'ambos'   (sin dato: local)
//   alcance_km    1–100, hasta dónde se desplaza    (si atiende a domicilio)
//   zona          ciudad o municipio que se publica (si atiende a domicilio)
//   nombres, cedula                                 (si es persona natural)
//   selfieCedula  ruta de la selfie sosteniendo la cédula (si es persona
//                 natural). Sin enlace público: se ve con un enlace temporal
//                 (selfieCedula.js) que solo reciben el negocio, el
//                 administrador y el certificador que lo tiene pendiente.
//   fotoEquipo    herramientas o vehículo de trabajo (si solo atiende a domicilio; privada)
//
// Servicios: typeService 'local' | 'domicilio' | 'ambos' (el campo que ya usa
// el panel; se escribe también como modalidad). Sin dato: local. Un servicio
// solo se ofrece si el negocio presta esa modalidad.
//
// La selfie se borra 30 días después de la decisión del certificador (se
// conserva el resultado). Si nunca hubo decisión, 90 días después de subirla.
// Todo lo de este archivo son funciones puras.

const TIPOS_PERSONA = ['juridica', 'natural'];
const MODALIDADES = ['local', 'domicilio', 'ambos'];
const DIAS_SELFIE_TRAS_DECISION = 30;
const DIAS_SELFIE_SIN_DECISION = 90;
const DIA_MS = 24 * 60 * 60 * 1000;

const tipoPersonaDe = (f) => (f && f.tipo_persona === 'natural' ? 'natural' : 'juridica');
const modalidadDe = (f) => (f && MODALIDADES.includes(f.modalidad) ? f.modalidad : 'local');
const atiendeEnLocal = (f) => modalidadDe(f) !== 'domicilio';
const atiendeADomicilio = (f) => modalidadDe(f) !== 'local';

const texto = (v, max) =>
  String(v == null ? '' : v)
    .replace(/[\u0000-\u001f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/** "v12345678", "V-12.345.678" → "V-12345678"; otra cosa → null. */
const limpiarCedula = (v) => {
  const m = String(v == null ? '' : v)
    .toUpperCase()
    .replace(/[\s.]/g, '')
    .match(/^([VE])-?(\d{5,9})$/);
  return m ? `${m[1]}-${m[2]}` : null;
};

/**
 * Valida los campos nuevos que trae una petición (solo los que vienen).
 * Devuelve { campos } con los valores limpios o { error } con un mensaje
 * para el negocio. No mira la ficha guardada.
 */
const limpiarDatosNegocio = (cuerpo) => {
  const c = cuerpo && typeof cuerpo === 'object' ? cuerpo : {};
  const tiene = (k) => Object.prototype.hasOwnProperty.call(c, k) && c[k] !== undefined && c[k] !== null;
  const campos = {};
  if (tiene('tipo_persona')) {
    if (!TIPOS_PERSONA.includes(c.tipo_persona)) return { error: 'Indica si eres una empresa o una persona natural.' };
    campos.tipo_persona = c.tipo_persona;
  }
  if (tiene('modalidad')) {
    if (!MODALIDADES.includes(c.modalidad)) return { error: 'Indica si atiendes en tu local, a domicilio o ambos.' };
    campos.modalidad = c.modalidad;
  }
  if (tiene('alcance_km') && c.alcance_km !== '') {
    const n = Number(c.alcance_km);
    if (!Number.isInteger(n) || n < 1 || n > 100) return { error: 'La distancia que recorres debe estar entre 1 y 100 km.' };
    campos.alcance_km = n;
  }
  if (tiene('zona')) {
    const z = texto(c.zona, 80);
    if (c.zona !== '' && z.length < 3) return { error: 'Escribe la ciudad o el municipio donde atiendes.' };
    campos.zona = z;
  }
  if (tiene('nombres')) {
    const n = texto(c.nombres, 100);
    if (c.nombres !== '' && n.length < 3) return { error: 'Escribe tus nombres y apellidos.' };
    campos.nombres = n;
  }
  if (tiene('cedula') && c.cedula !== '') {
    // Las apps anteriores ya mandaban `cedula` con cualquier formato: solo se
    // exige el formato cuando la persona natural la declara.
    const ce = limpiarCedula(c.cedula);
    if (!ce && c.tipo_persona === 'natural') {
      return { error: 'La cédula debe ser V o E seguida del número, por ejemplo V-12345678.' };
    }
    campos.cedula = ce || texto(c.cedula, 20);
  }
  return { campos };
};

const presente = (v) => typeof v === 'string' ? v.trim() !== '' : v != null && v !== '';

/**
 * ¿La identidad de esta persona natural ya fue aprobada, con la cédula que
 * tiene ahora? (Una cédula distinta necesita otra revisión.)
 */
const identidadAprobada = (f) => {
  const r = f && f.identidad_revisada;
  return !!(r && r.resultado === 'Aprobado' && r.cedula && r.cedula === f.cedula);
};

/**
 * Mensaje si la petición cambia la cédula de una persona natural cuya
 * identidad ya se aprobó con otra; null si no.
 */
const cambioDeCedulaBloqueado = (actual, campos) => {
  const r = actual && actual.identidad_revisada;
  if (!r || r.resultado !== 'Aprobado' || !r.cedula) return null;
  if (!campos || !Object.prototype.hasOwnProperty.call(campos, 'cedula')) return null;
  if (tipoPersonaDe({ ...actual, ...campos }) !== 'natural') return null;
  return campos.cedula === r.cedula ? null : 'Tu identidad ya se verificó con otra cédula. Para cambiarla, escribe a Solvers.';
};

/**
 * Lo que le falta a una ficha para pasar a revisión, en texto para mostrar.
 * Misma regla para el estatus inicial, el paso a revisión y el certificador.
 */
const faltantesParaRevision = (f) => {
  const ficha = f || {};
  const faltan = [];
  if (!presente(ficha.rifIdFiscal)) faltan.push('Documento del RIF');
  if (tipoPersonaDe(ficha) === 'natural') {
    if (!presente(ficha.nombres)) faltan.push('Nombres y apellidos');
    if (!limpiarCedula(ficha.cedula)) faltan.push('Número de cédula');
    // Tras la decisión la selfie se borra: cuenta el resultado guardado.
    if (!presente(ficha.selfieCedula) && !identidadAprobada(ficha)) faltan.push('Selfie con la cédula');
  }
  if (atiendeEnLocal(ficha)) {
    if (!presente(ficha.fotoFrenteTaller)) faltan.push('Foto del frente del local');
    if (!presente(ficha.fotoInternaTaller)) faltan.push('Foto del interior del local');
  } else if (!presente(ficha.fotoEquipo)) {
    faltan.push('Foto de tu equipo de trabajo');
  }
  if (atiendeADomicilio(ficha)) {
    if (!presente(ficha.zona)) faltan.push('Zona donde atiendes');
    if (!(Number(ficha.alcance_km) >= 1)) faltan.push('Distancia que recorres');
  }
  return faltan;
};

/** Modalidad efectiva de un servicio guardado (typeService manda: lo edita el panel). */
const modalidadDeServicio = (s) => {
  if (s && MODALIDADES.includes(s.typeService)) return s.typeService;
  if (s && MODALIDADES.includes(s.modalidad)) return s.modalidad;
  return 'local';
};

/** ¿El negocio presta hoy este servicio en su modalidad? */
const servicioDisponible = (servicio, negocio) => {
  const m = modalidadDeServicio(servicio);
  if (m === 'local') return atiendeEnLocal(negocio);
  if (m === 'domicilio') return atiendeADomicilio(negocio);
  return true;
};

/**
 * Modalidad con la que se guarda un servicio: la pedida si el negocio la
 * ofrece; si no, la del negocio cuando es una sola; si el negocio hace ambas,
 * la pedida o, sin pedir, la que ya tenía (o local).
 */
const modalidadParaGuardar = (pedida, negocio, anterior) => {
  const delNegocio = modalidadDe(negocio);
  if (delNegocio !== 'ambos') return delNegocio;
  if (MODALIDADES.includes(pedida)) return pedida;
  return anterior ? modalidadDeServicio(anterior) : 'local';
};

/** ¿El servicio coincide con el filtro del conductor ('local' o 'domicilio')? */
const coincideModalidad = (filtro, servicio, negocio) => {
  if (!servicioDisponible(servicio, negocio)) return false;
  if (filtro !== 'local' && filtro !== 'domicilio') return true;
  const m = modalidadDeServicio(servicio);
  if (filtro === 'local') return atiendeEnLocal(negocio) && m !== 'domicilio';
  return atiendeADomicilio(negocio) && m !== 'local';
};

/**
 * Distancia que se publica de un negocio solo a domicilio: redondeada hacia
 * arriba a múltiplos de 2 km, para no revelar dónde está su base.
 */
const distanciaPublica = (km, negocio) => {
  if (!Number.isFinite(km)) return km;
  if (atiendeEnLocal(negocio)) return km;
  return Math.max(2, Math.ceil(km / 2) * 2);
};

const msDe = (v) => {
  if (!v) return NaN;
  if (typeof v.toDate === 'function') return v.toDate().getTime();
  if (typeof v._seconds === 'number') return v._seconds * 1000;
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  return new Date(v).getTime();
};

/**
 * ¿Ya hay que borrar la selfie de esta ficha? La decisión solo cuenta para la
 * selfie que se revisó: una subida después tiene su propio plazo.
 */
const selfieVencida = (f, ahora = Date.now()) => {
  if (!f || !presente(f.selfieCedula)) return false;
  const r = f.identidad_revisada;
  const decision = r && r.selfie === f.selfieCedula ? msDe(r.fecha) : NaN;
  if (Number.isFinite(decision)) return ahora - decision >= DIAS_SELFIE_TRAS_DECISION * DIA_MS;
  const subida = msDe(f.selfie_subida_en);
  if (Number.isFinite(subida)) return ahora - subida >= DIAS_SELFIE_SIN_DECISION * DIA_MS;
  return false;
};

module.exports = {
  TIPOS_PERSONA,
  MODALIDADES,
  DIAS_SELFIE_TRAS_DECISION,
  DIAS_SELFIE_SIN_DECISION,
  tipoPersonaDe,
  modalidadDe,
  atiendeEnLocal,
  atiendeADomicilio,
  limpiarCedula,
  limpiarDatosNegocio,
  faltantesParaRevision,
  identidadAprobada,
  cambioDeCedulaBloqueado,
  modalidadDeServicio,
  servicioDisponible,
  modalidadParaGuardar,
  coincideModalidad,
  distanciaPublica,
  selfieVencida,
};
