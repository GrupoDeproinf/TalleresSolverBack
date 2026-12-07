// Extiende hasta una fecha fija el plan GRATIS de los talleres aprobados.
// (Revisado con Codex.)
//
// Por qué existe: el plan GRATIS dura 5 días y, mientras no se cobre, alguien
// lo reasignaba a mano a cada taller para que la tarea de vencimiento
// (getPlanesActivos: 00:00, 10:00 y 20:00 de Caracas) no apagara sus
// servicios. Este script mueve la fecha de fin de todos de una vez; con eso
// tampoco salen los avisos de "tu plan vence" hasta 3 días antes de la fecha
// nueva.
//
// POR DEFECTO NO ESCRIBE NADA: muestra qué haría. Solo escribe con --aplicar.
//
//   cd /var/www/html/TalleresSolverBack
//   node scripts/extender-plan-gratis.js --hasta=2027-03-08             (simulación)
//   node scripts/extender-plan-gratis.js --hasta=2027-03-08 --aplicar   (escribe)
//   node scripts/extender-plan-gratis.js --revertir=RUTA_DEL_RESPALDO   (simula deshacer)
//   node scripts/extender-plan-gratis.js --revertir=RUTA_DEL_RESPALDO --aplicar
//
// --hasta es un día (AAAA-MM-DD); la fecha de fin queda a las 12:00 de Caracas
// de ese día. Usar la MISMA fecha en la simulación, al aplicar y al reintentar.
//
// Qué toca, y nada más:
//   · Usuarios/{taller}.subscripcion_actual.fecha_fin
//   · Subscripciones/{id de esa suscripción}.fecha_fin (si el documento existe)
// Las dos escrituras de cada taller van en una misma transacción. Nunca acorta
// una fecha, no cambia estados, no crea suscripciones, no toca servicios, no
// cambia la vigencia del plan para talleres nuevos y no envía avisos.
// Antes de escribir guarda en ~/respaldos-solvers/ un archivo con las fechas
// anteriores para poder deshacer; si no puede guardarlo, no escribe.
//
// No se puede aplicar cerca de la tarea de vencimiento (±15 min de las 00:00,
// 10:00 y 20:00 de Caracas): esa tarea lee y escribe sin revalidar. Lo seguro
// es correrlo cuando ningún plan está vencido (la tarea entonces no escribe
// nada) y lejos de esas horas.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { admin, db } = require('../src/firebase');

const DIA = 24 * 60 * 60 * 1000;
const MAX_DIAS = 365;
const CARACAS_UTC = -4; // Venezuela no cambia de hora.
const HORAS_CRON = [0, 10, 20];
const MARGEN_CRON_MIN = 15;

const txt = (v) => String(v == null ? '' : v).trim();
const ms = (v) => {
  if (!v) return 0;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v._seconds === 'number') return v._seconds * 1000;
  return 0;
};
const fecha = (m) => {
  if (!m) return '(sin fecha)';
  const d = new Date(m + CARACAS_UTC * 60 * 60 * 1000);
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} Caracas`;
};
const valor = (nombre) => {
  const arg = process.argv.find((a) => a.startsWith(`--${nombre}=`));
  return arg ? arg.slice(nombre.length + 3) : null;
};

/** "2027-03-08" → ms de las 12:00 de Caracas de ese día; null si no es válida. */
const mediodiaCaracas = (dia) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(txt(dia));
  if (!m) return null;
  const [a, me, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(a, me - 1, d, 12 - CARACAS_UTC, 0, 0);
  const v = new Date(t + CARACAS_UTC * 60 * 60 * 1000);
  if (v.getUTCFullYear() !== a || v.getUTCMonth() !== me - 1 || v.getUTCDate() !== d) return null;
  return t;
};

/** Minutos hasta la ejecución más cercana (antes o después) de la tarea de vencimiento. */
const minutosAlCron = (ahoraMs) => {
  const local = new Date(ahoraMs + CARACAS_UTC * 60 * 60 * 1000);
  const minDelDia = local.getUTCHours() * 60 + local.getUTCMinutes();
  return Math.min(...HORAS_CRON.flatMap((h) => {
    const dif = Math.abs(minDelDia - h * 60);
    return [dif, 24 * 60 - dif];
  }));
};

/** true si la suscripción actual es el plan gratis en curso. */
const esGratisEnCurso = (sub) => {
  if (!sub || typeof sub !== 'object') return false;
  if (txt(sub.nombre).toUpperCase() !== 'GRATIS') return false;
  if (txt(sub.status) !== 'Aprobado') return false;
  if (sub.pendiente_inicio === true) return false;
  const monto = parseFloat(String(sub.monto == null ? '0' : sub.monto).replace(',', '.'));
  if (Number.isNaN(monto) || monto !== 0) return false;
  return ms(sub.fecha_inicio) > 0 && ms(sub.fecha_fin) > 0;
};

const cabecera = (aplicar) => {
  const proyecto = (admin.app().options.credential && admin.app().options.credential.projectId)
    || admin.app().options.projectId || '(desconocido)';
  console.log('Proyecto de Firebase:', proyecto);
  console.log(aplicar ? 'MODO: APLICAR (se escribirá)' : 'MODO: SIMULACIÓN (no se escribe nada)');
};

const cercaDelCron = () => {
  const falta = minutosAlCron(Date.now());
  if (falta > MARGEN_CRON_MIN) return false;
  console.error(`Faltan o pasaron ${falta} min de la tarea de vencimiento (00:00, 10:00 y 20:00 de Caracas).`);
  console.error(`Espera a estar a más de ${MARGEN_CRON_MIN} min y repite. No se escribió nada.`);
  process.exitCode = 1;
  return true;
};

/**
 * Mueve la fecha de fin de un taller y de su suscripción espejo en una sola
 * transacción, solo si todo sigue como se observó. `de` es la fecha que debe
 * tener ahora; `a`, la que se escribe.
 */
const moverFecha = (c, deMs, aMs) => db.runTransaction(async (t) => {
  const ref = db.collection('Usuarios').doc(c.uid);
  const espejoRef = c.subUid ? db.collection('Subscripciones').doc(c.subUid) : null;
  const snap = await t.get(ref);
  const espejo = espejoRef ? await t.get(espejoRef) : null;
  const u = snap.data() || {};
  const sub = u.subscripcion_actual;
  if (!snap.exists || txt(u.status) !== 'Aprobado') return { ok: false, motivo: 'el taller ya no está aprobado' };
  if (!esGratisEnCurso(sub)) return { ok: false, motivo: 'ya no tiene el plan GRATIS en curso' };
  if (txt(sub.uid) !== c.subUid) return { ok: false, motivo: 'tiene otra suscripción (alguien la reasignó)' };
  if (ms(sub.fecha_fin) !== deMs) return { ok: false, motivo: 'su fecha de fin cambió mientras tanto' };
  const nueva = admin.firestore.Timestamp.fromMillis(aMs);
  t.update(ref, { 'subscripcion_actual.fecha_fin': nueva });
  const hayEspejo = !!(espejo && espejo.exists);
  if (hayEspejo) t.update(espejoRef, { fecha_fin: nueva });
  return { ok: true, hayEspejo };
});

const extender = async (hasta, aplicar) => {
  const nuevoFinMs = mediodiaCaracas(hasta);
  const ahora = Date.now();
  if (!nuevoFinMs || nuevoFinMs < ahora + DIA || nuevoFinMs > ahora + MAX_DIAS * DIA) {
    console.error(`--hasta debe ser un día AAAA-MM-DD entre mañana y ${MAX_DIAS} días desde hoy. No se hizo nada.`);
    process.exitCode = 1;
    return;
  }
  cabecera(aplicar);
  console.log(`Fecha de fin nueva: ${fecha(nuevoFinMs)}`);
  console.log('');
  if (aplicar && cercaDelCron()) return;

  const snap = await db.collection('Usuarios').where('typeUser', '==', 'Taller').get();
  const cuenta = { talleres: 0, aExtender: 0, yaMasLejos: 0, saltados: {} };
  const saltar = (motivo) => { cuenta.saltados[motivo] = (cuenta.saltados[motivo] || 0) + 1; };
  const cambios = [];

  snap.forEach((d) => {
    const u = d.data() || {};
    cuenta.talleres += 1;
    if (txt(u.status) !== 'Aprobado') { saltar(`taller en estado "${txt(u.status) || '(vacío)'}"`); return; }
    const sub = u.subscripcion_actual;
    if (!sub) { saltar('sin suscripción'); return; }
    if (!esGratisEnCurso(sub)) {
      saltar(`plan "${txt(sub.nombre) || '(sin nombre)'}" en estado "${txt(sub.status) || '(vacío)'}"`);
      return;
    }
    const finActual = ms(sub.fecha_fin);
    if (finActual >= nuevoFinMs) { cuenta.yaMasLejos += 1; return; }
    cuenta.aExtender += 1;
    cambios.push({ uid: d.id, negocio: txt(u.nombre).slice(0, 32), subUid: txt(sub.uid), finActual });
  });

  console.log('Talleres leídos:', cuenta.talleres);
  console.log('Con plan GRATIS en curso a extender:', cuenta.aExtender);
  console.log('Con fecha de fin ya igual o posterior (no se tocan):', cuenta.yaMasLejos);
  console.log('No se tocan:', JSON.stringify(cuenta.saltados));
  console.log('');
  console.table(cambios.map((c) => ({ negocio: c.negocio, finActual: fecha(c.finActual), finNuevo: fecha(nuevoFinMs) })));

  if (!aplicar) {
    console.log('Simulación terminada. Para escribir, repite el mismo comando añadiendo --aplicar');
    return;
  }

  // El respaldo se guarda ANTES de escribir nada, con todo lo que se va a
  // intentar (uid, suscripción, fecha anterior y fecha a escribir). Así, aunque
  // el proceso se corte a mitad, queda registro para deshacer: al revertir se
  // comprueba cada taller y se saltan los que no llegaron a cambiarse.
  const hechos = [];
  const planeados = cambios.map((c) => ({ uid: c.uid, negocio: c.negocio, subUid: c.subUid, antesMs: c.finActual, escritoMs: nuevoFinMs }));
  const carpeta = path.join(os.homedir(), 'respaldos-solvers');
  const archivo = path.join(carpeta, `extension-plan-gratis-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  const guardarRespaldo = () => fs.writeFileSync(archivo, JSON.stringify({ hasta, escritoMs: nuevoFinMs, planeados, hechos }, null, 1));
  try {
    fs.mkdirSync(carpeta, { recursive: true });
    guardarRespaldo();
  } catch (e) {
    console.error('No se pudo crear el archivo de respaldo, así que no se escribió nada:', e && e.message);
    process.exitCode = 1;
    return;
  }
  console.log('Respaldo para deshacer:', archivo);

  const conflictos = [];
  let sinEspejo = 0;
  for (const c of cambios) {
    try {
      const r = await moverFecha(c, c.finActual, nuevoFinMs);
      if (!r.ok) { conflictos.push(`${c.negocio}: ${r.motivo}`); continue; }
      if (!r.hayEspejo) sinEspejo += 1;
      hechos.push({ uid: c.uid, negocio: c.negocio, subUid: c.subUid, antesMs: c.finActual, escritoMs: nuevoFinMs, espejo: r.hayEspejo });
      guardarRespaldo();
    } catch (e) {
      conflictos.push(`${c.negocio}: ${e && e.message}`);
    }
  }

  console.log('');
  console.log(`Talleres extendidos: ${hechos.length} de ${cambios.length} | sin documento espejo en Subscripciones: ${sinEspejo}`);
  if (conflictos.length) {
    console.log('No se tocaron (revísalos y repite el mismo comando si procede):');
    conflictos.forEach((f) => console.log('  -', f));
    process.exitCode = 1;
  }
};

const revertir = async (archivo, aplicar) => {
  let datos;
  try {
    datos = JSON.parse(fs.readFileSync(archivo, 'utf8'));
  } catch (e) {
    console.error('No se pudo leer el respaldo:', e && e.message);
    process.exitCode = 1;
    return;
  }
  // Se parte de lo planeado (no solo de lo confirmado), por si el proceso se
  // cortó entre escribir en la base y anotar el resultado.
  const hechos = Array.isArray(datos && datos.planeados) ? datos.planeados
    : Array.isArray(datos && datos.hechos) ? datos.hechos : [];
  cabecera(aplicar);
  console.log(`Deshacer ${hechos.length} extensiones del respaldo ${archivo}`);
  console.table(hechos.map((h) => ({ negocio: h.negocio, finAhora: fecha(h.escritoMs), volveriaA: fecha(h.antesMs) })));
  if (!aplicar) {
    console.log('Simulación terminada. Para deshacer de verdad, repite el comando añadiendo --aplicar');
    return;
  }
  if (cercaDelCron()) return;
  let ok = 0;
  const conflictos = [];
  for (const h of hechos) {
    try {
      // Solo vuelve atrás si sigue siendo la misma suscripción con la fecha que se escribió.
      const r = await moverFecha({ uid: h.uid, subUid: txt(h.subUid) }, h.escritoMs, h.antesMs);
      if (r.ok) ok += 1; else conflictos.push(`${h.negocio}: ${r.motivo}`);
    } catch (e) {
      conflictos.push(`${h.negocio}: ${e && e.message}`);
    }
  }
  console.log(`Deshechas: ${ok} de ${hechos.length}`);
  if (conflictos.length) {
    console.log('No se tocaron (no llegaron a extenderse, o cambiaron después):');
    conflictos.forEach((f) => console.log('  -', f));
    process.exitCode = 1;
  }
};

const main = async () => {
  const aplicar = process.argv.includes('--aplicar');
  const hasta = valor('hasta');
  const respaldo = valor('revertir');
  if (hasta && respaldo) {
    console.error('Usa --hasta o --revertir, no los dos. No se hizo nada.');
    process.exitCode = 1;
    return;
  }
  if (respaldo) return revertir(respaldo, aplicar);
  if (hasta) return extender(hasta, aplicar);
  console.error('Falta --hasta=AAAA-MM-DD (o --revertir=archivo). No se hizo nada.');
  process.exitCode = 1;
  return undefined;
};

if (require.main === module) {
  main()
    .catch((e) => {
      console.error('No se pudo completar:', e && e.message);
      process.exitCode = 1;
    })
    .finally(() => admin.app().delete().catch(() => {}));
}

module.exports = { esGratisEnCurso, mediodiaCaracas, minutosAlCron };
