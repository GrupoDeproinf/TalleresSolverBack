// Cambia cuántos días dura el plan GRATIS para los talleres que se aprueben
// de ahora en adelante. (Revisado con Codex.)
//
// Por qué es un cambio de datos y no de código: tanto la API
// (arrancarVigenciaPlan) como el panel (startPendingSubscriptionOnApproval)
// calculan la fecha de fin con la "vigencia" guardada en la suscripción del
// taller, y esa vigencia se copia del documento del plan GRATIS en la
// colección Planes cuando el taller se registra. Cambiando ese documento, la
// regla queda igual para la API, el panel y la app (que muestra la vigencia
// que lee del plan), sin desplegar nada.
//
// LA REGLA VIGENTE SON 5 DÍAS GRATIS DESDE LA APROBACIÓN. El 7 dic 2026 se
// probó con 90 y se volvió a 5 el mismo día. Cambiar esa cifra es una decisión
// de Albert: no se ejecuta con --aplicar sin que él lo haya pedido.
//
// POR DEFECTO NO ESCRIBE NADA: muestra qué haría. Solo escribe con --aplicar,
// y entonces hay que repetir el nombre del proyecto de Firebase que la
// simulación muestra en su primera línea, para no escribir en otro por error.
//
//   cd /var/www/html/TalleresSolverBack
//   node scripts/vigencia-plan-gratis.js --dias=N                                  (simulación)
//   node scripts/vigencia-plan-gratis.js --dias=N --aplicar --proyecto=<proyecto>  (escribe)
//
// Qué toca, y nada más:
//   · Planes/{plan gratis}.vigencia
//   · La vigencia de las suscripciones GRATIS que aún NO han empezado a contar
//     (talleres registrados y todavía sin aprobar): en
//     Usuarios/{taller}.subscripcion_actual.vigencia y en su espejo de
//     Subscripciones, para que al aprobarlos reciban los mismos días.
// No toca los planes que ya empezaron (para esos está extender-plan-gratis.js),
// no cambia fechas ni estados, no toca servicios ni envía avisos.
// Para volver atrás basta repetirlo con el número anterior (p. ej. --dias=5):
// eso cambia el plan y las suscripciones que sigan sin empezar, pero NO acorta
// los plazos de los talleres que ya se hayan aprobado entretanto. Además
// guarda los valores anteriores en ~/respaldos-solvers/.
//
// Mientras se aplica no conviene aprobar talleres: una aprobación que ya leyó
// la vigencia anterior puede escribir sus fechas con los días viejos. Si pasa,
// se corrige con extender-plan-gratis.js.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { admin, db } = require('../src/firebase');

const PLAN_GRATIS_ID = 'IPbc9VN1kmvIwrZHzNpd';
const MAX_DIAS = 365;

const txt = (v) => String(v == null ? '' : v).trim();
const esMontoCero = (v) => {
  const n = parseFloat(String(v == null ? '0' : v).replace(',', '.'));
  return !Number.isNaN(n) && n === 0;
};
/** Conserva el tipo con el que estaba guardada la vigencia (texto o número). */
const conTipo = (anterior, dias) => (typeof anterior === 'number' ? dias : String(dias));

/** true si es una suscripción GRATIS que todavía no empezó a contar. */
const esGratisPendiente = (sub) => !!sub && typeof sub === 'object'
  && txt(sub.nombre).toUpperCase() === 'GRATIS'
  && esMontoCero(sub.monto)
  && sub.pendiente_inicio === true
  && !sub.fecha_inicio
  && !sub.fecha_fin;

const main = async () => {
  const arg = process.argv.find((a) => a.startsWith('--dias='));
  const crudo = arg ? arg.slice('--dias='.length) : '';
  const dias = /^\d+$/.test(crudo) ? parseInt(crudo, 10) : NaN;
  const aplicar = process.argv.includes('--aplicar');
  if (Number.isNaN(dias) || dias < 1 || dias > MAX_DIAS) {
    console.error(`Falta --dias=N (entero entre 1 y ${MAX_DIAS}). No se hizo nada.`);
    process.exitCode = 1;
    return;
  }

  const proyecto = (admin.app().options.credential && admin.app().options.credential.projectId)
    || admin.app().options.projectId || '(desconocido)';
  console.log('Proyecto de Firebase:', proyecto);
  if (aplicar) {
    const argP = process.argv.find((a) => a.startsWith('--proyecto='));
    const confirmado = argP ? argP.slice('--proyecto='.length).trim() : '';
    if (!confirmado || proyecto === '(desconocido)' || confirmado !== proyecto) {
      console.error(`Para escribir hay que confirmar el proyecto: añade --proyecto=${proyecto === '(desconocido)' ? '<proyecto>' : proyecto}`
        + (proyecto === '(desconocido)' ? ' (no se pudo saber a qué proyecto está conectado; no se escribe).' : '.')
        + ' No se hizo nada.');
      process.exitCode = 1;
      return;
    }
  }
  console.log(aplicar ? 'MODO: APLICAR (se escribirá)' : 'MODO: SIMULACIÓN (no se escribe nada)');
  console.log('');

  const planRef = db.collection('Planes').doc(PLAN_GRATIS_ID);
  const planSnap = await planRef.get();
  const plan = planSnap.exists ? (planSnap.data() || {}) : null;
  if (!plan || txt(plan.nombre).toUpperCase() !== 'GRATIS' || !esMontoCero(plan.monto)) {
    console.error('El documento del plan GRATIS no existe, no se llama GRATIS o su monto no es 0. No se hizo nada.');
    process.exitCode = 1;
    return;
  }
  const planCambia = txt(plan.vigencia) !== String(dias);
  console.log(`Plan GRATIS — vigencia para talleres nuevos: "${txt(plan.vigencia)}" → "${dias}" días${planCambia ? '' : ' (ya estaba así)'}`);

  const snap = await db.collection('Usuarios').where('typeUser', '==', 'Taller').get();
  const pendientes = [];
  let empezados = 0;
  snap.forEach((d) => {
    const u = d.data() || {};
    if (txt(u.status) === 'Eliminado') return;
    const sub = u.subscripcion_actual;
    if (!esGratisPendiente(sub)) {
      if (sub && txt(sub.nombre).toUpperCase() === 'GRATIS' && sub.fecha_inicio) empezados += 1;
      return;
    }
    if (txt(sub.vigencia) === String(dias)) return;
    pendientes.push({
      uid: d.id, negocio: txt(u.nombre).slice(0, 32), situacion: txt(u.status), subUid: txt(sub.uid), antes: sub.vigencia,
    });
  });

  console.log(`Talleres sin aprobar con plan GRATIS pendiente de empezar, a actualizar: ${pendientes.length}`);
  console.log(`Talleres con plan GRATIS ya empezado (no se tocan aquí): ${empezados}`);
  if (pendientes.length) {
    console.table(pendientes.map((p) => ({ negocio: p.negocio, situacion: p.situacion, antes: txt(p.antes), despues: String(dias) })));
  }

  if (!aplicar) {
    console.log('');
    console.log(`Simulación terminada. Para escribir, repite el mismo comando añadiendo --aplicar --proyecto=${proyecto}`);
    console.log('Recuerda: cambiar los días del plan GRATIS requiere una decisión de Albert.');
    return;
  }

  // Respaldo antes de escribir; si no se puede guardar, no se toca la base.
  const carpeta = path.join(os.homedir(), 'respaldos-solvers');
  const archivo = path.join(carpeta, `vigencia-plan-gratis-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  try {
    fs.mkdirSync(carpeta, { recursive: true });
    fs.writeFileSync(archivo, JSON.stringify({
      dias, planAntes: plan.vigencia === undefined ? null : plan.vigencia, pendientes,
    }, null, 1));
  } catch (e) {
    console.error('No se pudo crear el archivo de respaldo, así que no se escribió nada:', e && e.message);
    process.exitCode = 1;
    return;
  }
  console.log('');
  console.log('Respaldo de los valores anteriores:', archivo);

  if (planCambia) {
    await db.runTransaction(async (t) => {
      const actual = (await t.get(planRef)).data() || {};
      if (txt(actual.nombre).toUpperCase() !== 'GRATIS' || !esMontoCero(actual.monto)) {
        throw new Error('el plan GRATIS cambió mientras tanto');
      }
      t.update(planRef, { vigencia: conTipo(actual.vigencia, dias) });
    });
    console.log('Vigencia del plan GRATIS actualizada.');
  }

  let hechos = 0;
  let espejos = 0;
  const conflictos = [];
  for (const p of pendientes) {
    try {
      const r = await db.runTransaction(async (t) => {
        const ref = db.collection('Usuarios').doc(p.uid);
        const espejoRef = p.subUid ? db.collection('Subscripciones').doc(p.subUid) : null;
        const snapU = await t.get(ref);
        const espejo = espejoRef ? await t.get(espejoRef) : null;
        // La aprobación busca los espejos pendientes por taller, no por id:
        // se actualizan también los que tengan otro id.
        const otros = await t.get(db.collection('Subscripciones')
          .where('taller_uid', '==', p.uid).where('pendiente_inicio', '==', true));
        const sub = (snapU.data() || {}).subscripcion_actual;
        // Solo si sigue sin empezar y es la misma suscripción que se leyó.
        if (!esGratisPendiente(sub)) return 'ya empezó a contar o cambió de plan';
        if (txt(sub.uid) !== p.subUid) return 'tiene otra suscripción';
        t.update(ref, { 'subscripcion_actual.vigencia': conTipo(sub.vigencia, dias) });
        const vistos = new Set();
        if (espejo && espejo.exists && esGratisPendiente(espejo.data())) {
          t.update(espejoRef, { vigencia: conTipo(espejo.data().vigencia, dias) });
          vistos.add(espejoRef.id);
        }
        otros.docs.forEach((d) => {
          if (vistos.has(d.id) || !esGratisPendiente(d.data())) return;
          t.update(d.ref, { vigencia: conTipo(d.data().vigencia, dias) });
          vistos.add(d.id);
        });
        espejos += vistos.size;
        return null;
      });
      if (r) conflictos.push(`${p.negocio}: ${r}`); else hechos += 1;
    } catch (e) {
      conflictos.push(`${p.negocio}: ${e && e.message}`);
    }
  }

  console.log(`Talleres pendientes actualizados: ${hechos} de ${pendientes.length} | suscripciones espejo actualizadas: ${espejos}`);
  if (conflictos.length) {
    console.log('No se tocaron:');
    conflictos.forEach((c) => console.log('  -', c));
    process.exitCode = 1;
  }
};

if (require.main === module) {
  main()
    .catch((e) => {
      console.error('No se pudo completar:', e && e.message);
      process.exitCode = 1;
    })
    .finally(() => admin.app().delete().catch(() => {}));
}

module.exports = { esGratisPendiente };
