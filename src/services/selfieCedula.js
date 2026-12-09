// Selfie con la cédula de las personas naturales.
//
// - Se guarda en documents/<uid>/selfieCedula-<marca>.<ext>, con un nombre
//   nuevo en cada subida y SIN enlace de descarga: en la ficha queda solo la
//   ruta.
// - Para verla se pide un enlace temporal (5 minutos) a
//   POST /api/usuarios/selfieCedula {uid}. Lo reciben el propio negocio, el
//   administrador y el certificador que tiene ese negocio entre sus
//   pendientes. Cada entrega al personal queda en el registro.
// - Se borra 30 días después de la decisión sobre esa selfie (90 si nunca la
//   hubo) y cuando se reemplaza por otra. Se conserva el resultado.
const crypto = require('crypto');
const { admin, db, bucket } = require('../firebase');
const { selfieVencida } = require('./perfilNegocio');

const MINUTOS_ENLACE = 5;

/** ¿Es la ruta de una selfie de este negocio? Función pura. */
const esRutaSelfie = (uid, ruta) =>
  typeof ruta === 'string' &&
  typeof uid === 'string' &&
  uid !== '' &&
  !uid.includes('/') &&
  ruta.startsWith(`documents/${uid}/selfieCedula-`) &&
  /^[A-Za-z0-9._-]+$/.test(ruta.slice(`documents/${uid}/`.length)) &&
  !ruta.includes('..');

/** Sube una selfie nueva (privada, sin enlace) y devuelve su ruta. */
const subirSelfie = async (uid, buffer, { ext, contentType }) => {
  const ruta = `documents/${uid}/selfieCedula-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  const archivo = bucket.file(ruta);
  await archivo.save(buffer, { metadata: { contentType }, validation: 'md5' });
  await archivo.makePrivate().catch(() => {});
  return ruta;
};

/** Campos para dejar una selfie anterior pendiente de borrar. */
const marcarParaBorrar = (ruta) => ({
  selfies_por_borrar: admin.firestore.FieldValue.arrayUnion(ruta),
  selfie_borrado_pendiente: true,
});

/** POST /usuarios/selfieCedula {uid} → enlace temporal de la selfie. */
const verSelfieCedula = async (req, res) => {
  try {
    const s = req.sesion;
    const uid = req.body && req.body.uid;
    if (!s || !s.uid) return res.status(401).send({ message: 'Inicia sesión para ver este documento.' });
    if (typeof uid !== 'string' || !uid.trim()) return res.status(400).send({ message: 'Falta el negocio.' });
    const { esStaff } = require('../middlewares/auth');
    const { esCertificador, motivoFueraDeAlcance } = require('./alcanceCertificador');
    const propio = s.uid === uid || s.uidAuth === uid;
    if (!propio) {
      if (!esStaff(s)) return res.status(403).send({ message: 'No tienes permiso para ver este documento.', codigo: 'SIN_PERMISO' });
      if (esCertificador(s) && (await motivoFueraDeAlcance(s, uid))) {
        return res.status(403).send({ message: 'Este negocio no está entre tus pendientes por revisar.', codigo: 'SIN_PERMISO' });
      }
    }
    const snap = await db.collection('Usuarios').doc(uid).get();
    const ruta = snap.exists ? (snap.data() || {}).selfieCedula : '';
    if (!esRutaSelfie(uid, ruta)) return res.status(404).send({ message: 'No hay selfie guardada.' });
    const expira = Date.now() + MINUTOS_ENLACE * 60 * 1000;
    const [url] = await bucket.file(ruta).getSignedUrl({ version: 'v4', action: 'read', expires: expira });
    if (!propio) console.log(`[selfie] ficha ${uid} vista por ${s.rol || 'personal'} ${s.uid}`);
    res.set('Cache-Control', 'no-store');
    return res.status(200).send({ url, expira: new Date(expira).toISOString() });
  } catch (e) {
    console.error('verSelfieCedula:', e && e.message);
    return res.status(500).send({ message: 'No se pudo abrir el documento.' });
  }
};

const borrarArchivo = async (ruta) => {
  try {
    await bucket.file(ruta).delete();
  } catch (e) {
    if (e && (e.code === 404 || e.code === '404')) return; // ya no estaba
    throw e;
  }
};

/**
 * Pasada diaria. a) Quita de la ficha las selfies vencidas (en una
 * transacción, solo si sigue siendo la misma) y las deja marcadas. b) Borra
 * los archivos marcados, nunca la selfie que la ficha tiene ahora. Si se
 * corta, la próxima pasada termina lo pendiente.
 */
const borrarSelfiesVencidas = async ({ ahora = Date.now() } = {}) => {
  const FV = admin.firestore.FieldValue;
  const r = { revisadas: 0, marcadas: 0, borradas: 0, fallidas: 0 };

  const conSelfie = await db.collection('Usuarios').where('selfieCedula', '>', '').get();
  for (const d of conSelfie.docs) {
    r.revisadas += 1;
    const data = d.data() || {};
    if (!selfieVencida(data, ahora)) continue;
    try {
      const marcada = await db.runTransaction(async (t) => {
        const snap = await t.get(d.ref);
        const actual = snap.exists ? snap.data() || {} : {};
        if (actual.selfieCedula !== data.selfieCedula || !selfieVencida(actual, ahora)) return false;
        t.update(d.ref, {
          selfieCedula: FV.delete(),
          selfie_subida_en: FV.delete(),
          selfie_borrada_en: new Date(ahora),
          ...(esRutaSelfie(d.id, actual.selfieCedula) ? marcarParaBorrar(actual.selfieCedula) : {}),
        });
        return true;
      });
      if (marcada) r.marcadas += 1;
    } catch (e) {
      r.fallidas += 1;
      console.error('selfies (marcar):', e && e.message);
    }
  }

  const pendientes = await db.collection('Usuarios').where('selfie_borrado_pendiente', '==', true).get();
  for (const d of pendientes.docs) {
    const data = d.data() || {};
    const lista = Array.isArray(data.selfies_por_borrar) ? data.selfies_por_borrar : [];
    const hechas = [];
    for (const ruta of lista) {
      // Solo selfies de este negocio, y nunca la que tiene ahora.
      if (!esRutaSelfie(d.id, ruta) || ruta === data.selfieCedula) {
        hechas.push(ruta);
        continue;
      }
      try {
        await borrarArchivo(ruta);
        hechas.push(ruta);
        r.borradas += 1;
      } catch (e) {
        r.fallidas += 1;
        console.error('selfies (borrar):', e && e.message);
      }
    }
    try {
      await db.runTransaction(async (t) => {
        const snap = await t.get(d.ref);
        const actual = snap.exists ? snap.data() || {} : {};
        const quedan = (Array.isArray(actual.selfies_por_borrar) ? actual.selfies_por_borrar : []).filter((x) => !hechas.includes(x));
        t.update(d.ref, quedan.length
          ? { selfies_por_borrar: quedan }
          : { selfies_por_borrar: FV.delete(), selfie_borrado_pendiente: FV.delete() });
      });
    } catch (e) {
      r.fallidas += 1;
      console.error('selfies (marca):', e && e.message);
    }
  }
  return r;
};

module.exports = { esRutaSelfie, subirSelfie, marcarParaBorrar, verSelfieCedula, borrarSelfiesVencidas, MINUTOS_ENLACE };
