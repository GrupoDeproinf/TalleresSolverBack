// Escrituras sobre la cuenta propia (perfil, documentos, vehículos,
// recordatorios, servicios, solicitudes, fecha de visita, reseñas): exigen
// sesión de su dueño también en modo report. Un intento sin permiso no cambia
// nada. Express de verdad y base en memoria: no toca nada real.
//   node scripts/probar-escrituras-cerradas.js            (modo report)
//   AUTH_MODE=enforce node scripts/probar-escrituras-cerradas.js
const path = require('path');
const http = require('http');

const MODO = (process.env.AUTH_MODE || 'report').toLowerCase();
process.env.AUTH_MODE = MODO;

const nuevaBase = () => ({
  Usuarios: {
    ana: { typeUser: 'Cliente', nombre: 'Ana', email: 'ana@x.com', phone: '0414' },
    t1: { typeUser: 'Taller', status: 'Aprobado', nombre: 'Taller 1', subscripcion_actual: { nombre: 'GRATIS', status: 'Aprobado', cantidad_servicios: '3' }, categorias: ['original'] },
    t2: { typeUser: 'Taller', status: 'Aprobado', nombre: 'Taller 2', subscripcion_actual: { nombre: 'GRATIS', status: 'Aprobado', cantidad_servicios: '3' }, categorias: ['original'] },
    cert: { typeUser: 'Certificador', nombre: 'Certificador' },
  },
  Admins: { a1: { email: 'jefe@solvers.com' } },
  Servicios: {
    s1: { uid_taller: 't1', estatus: true, uid_categoria: 'c1', nombre_categoria: 'Frenos' },
    s2: { uid_taller: 't2', estatus: true, uid_categoria: 'c2', nombre_categoria: 'Motor' },
  },
  Subscripciones: {},
  Categorias: { c1: { nombre: 'Frenos' }, c2: { nombre: 'Motor' } },
});
let datos = nuevaBase();
let sec = 0;
const reiniciar = () => { datos = nuevaBase(); };
const foto = () => JSON.stringify(datos);
const campo = (o, r) => r.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
const consulta = (n, f = []) => ({
  where: (c, op, v) => consulta(n, [...f, [c, op, v]]),
  limit: () => consulta(n, f),
  get: async () => {
    const docs = Object.entries(datos[n] || {})
      .filter(([, d]) => f.every(([c, op, v]) => (op === 'in' ? v.includes(campo(d, c)) : campo(d, c) === v)))
      .map(([id, d]) => ({ id, exists: true, ref: refDe(n, id), data: () => d }));
    return { empty: docs.length === 0, size: docs.length, docs, forEach: (fn) => docs.forEach(fn) };
  },
});
const poner = (n, id, c) => {
  const d = { ...((datos[n] || {})[id] || {}) };
  for (const [k, v] of Object.entries(c)) {
    if (k.includes('.')) { const [a, b] = k.split('.'); d[a] = { ...(d[a] || {}), [b]: v }; } else d[k] = v;
  }
  datos[n] = { ...(datos[n] || {}), [id]: d };
};
const refDe = (n, id) => ({
  id,
  get: async () => ({ id, exists: !!(datos[n] || {})[id], ref: refDe(n, id), data: () => (datos[n] || {})[id] }),
  update: async (c) => poner(n, id, c),
  set: async (c) => poner(n, id, c),
  delete: async () => { delete datos[n][id]; },
});
const db = {
  collection: (n) => ({
    ...consulta(n),
    doc: (id) => { if (typeof id !== 'string' || !id) throw new Error('id de documento inválido'); return refDe(n, id); },
    add: async (c) => { sec += 1; const id = `nuevo${sec}`; poner(n, id, c); return refDe(n, id); },
  }),
  batch: () => {
    const ops = [];
    return { update: (ref, c) => ops.push(() => ref.update(c)), delete: (ref) => ops.push(() => ref.delete()), set: (ref, c) => ops.push(() => ref.set(c)), commit: async () => { for (const o of ops) await o(); } };
  },
};
const ahora = () => ({ toMillis: () => Date.now() });
const servicioAuth = () => ({
  verifyIdToken: async (t) => {
    if (!t.startsWith('a.b.')) throw new Error('token inválido');
    const uid = t.replace(/^a\.b\./, '');
    return uid === 'jefe' ? { uid, email: 'jefe@solvers.com' } : { uid };
  },
  getUser: async (uid) => ({ uid }),
});
const admin = { auth: servicioAuth, firestore: { Timestamp: { now: ahora, fromMillis: (ms) => ({ toMillis: () => ms }) }, FieldValue: { delete: () => undefined } } };
const bucket = { name: 'prueba', getFiles: async () => [[]], file: () => ({ save: async () => {}, delete: async () => {} }) };
require.cache[path.resolve(__dirname, '../src/firebase.js')] = { exports: { admin, db, bucket }, loaded: true, id: 'f' };
require.cache[require.resolve('firebase/auth')] = { exports: { getAuth: () => ({}), signInWithEmailAndPassword: async () => ({}) }, loaded: true, id: 'fa' };
const fa = require('firebase-admin');
Object.defineProperty(fa, 'auth', { value: servicioAuth, configurable: true });
Object.defineProperty(fa, 'firestore', { value: Object.assign(() => db, admin.firestore), configurable: true });

const express = require('express');
const { autenticacion, RUTAS_SIEMPRE_ENFORCE, POLITICA } = require('../src/middlewares/auth');
const U = require('../src/services/usuarios.services');
const H = require('../src/services/home.services');
const { actualizarPerfilTaller } = require('../src/services/perfilTaller');

// ruta → [manejador, campo del dueño (o null si la regla solo pide sesión)]
const RUTAS = {
  '/usuarios/UpdateClient': [U.UpdateClient, 'uid'],
  '/usuarios/UpdateTaller': [U.UpdateTaller, 'uid'],
  '/usuarios/actualizarPerfilTaller': [actualizarPerfilTaller, 'uid'],
  '/usuarios/SaveTallerAll': [U.SaveTallerAll, 'uid'],
  '/usuarios/UpdateUsuariosAll': [U.UpdateUsuariosAll, 'uid'],
  '/usuarios/UpdateTallerUsuarioDocs': [U.UpdateTallerUsuarioDocs, 'uid'],
  '/usuarios/updateUsuarioDocumentacionConductor': [U.updateUsuarioDocumentacionConductor, 'uid'],
  '/usuarios/saveOrUpdateVehiculo': [U.saveOrUpdateVehiculo, 'uiduser'],
  '/usuarios/deleteVehiculo': [U.deleteVehiculo, 'uiduser'],
  '/usuarios/updateVehiculoKm': [U.updateVehiculoKm, 'uid_user'],
  '/usuarios/saveUpdateNotificationUser': [U.saveUpdateNotificationUser, 'uiduser'],
  '/usuarios/updateNotificationUser': [U.updateNotificationUser, 'uiduser'],
  '/usuarios/saveOrUpdateService': [U.saveOrUpdateService, 'uid_taller'],
  '/usuarios/saveSolicitud': [U.saveSolicitud, 'uid_usuario'],
  '/usuarios/updateScheduleDate': [U.updateScheduleDate, 'uid'],
  '/usuarios/updateSolicitudStatus': [U.updateSolicitudStatus, null],
  '/usuarios/updatePropuesta': [U.updatePropuesta, null],
  '/home/addCommentToService': [H.addCommentToService, null],
  '/home/addCommentToTaller': [H.addCommentToTaller, null],
};

const app = express();
app.use(express.json());
// Montado igual que en src/app.js: el control va sobre /api, antes de las rutas.
app.use('/api', autenticacion);
const ru = express.Router();
const rh = express.Router();
for (const [ruta, [fn]] of Object.entries(RUTAS)) {
  (ruta.startsWith('/home/') ? rh : ru).post(ruta.replace(/^\/(usuarios|home)/, ''), fn);
}
app.use('/api/usuarios', ru);
app.use('/api/home', rh);

let fallos = 0;
const ok = (c, m, x) => { process.stdout.write(`${c ? '✔' : '✘'} ${m}\n`); if (!c) { fallos += 1; process.stdout.write(`    ${JSON.stringify(x).slice(0, 600)}\n`); } };

(async () => {
  const g = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = () => {};
  const srv = http.createServer(app);
  await new Promise((listo) => srv.listen(0, '127.0.0.1', listo));
  const base = `http://127.0.0.1:${srv.address().port}/api`;
  const llamar = async (ruta, quien, body) => {
    const res = await fetch(base + ruta, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(quien ? { Authorization: quien.includes(' ') ? quien : `Bearer a.b.${quien}` } : {}) },
      body: JSON.stringify(body || {}),
    });
    const t = await res.text();
    let d; try { d = JSON.parse(t); } catch (e) { d = t; }
    return { status: res.status, data: d };
  };
  process.stdout.write(`Modo ${MODO}\n`);

  // Un cuerpo «con de todo»: si el control fallara, algo se escribiría.
  const cuerpo = (campo, uid) => ({
    ...(campo ? { [campo]: uid } : {}),
    nombre: 'CAMBIADO', Nombre: 'CAMBIADO', phone: '000', token: 'ROBADO', status: 'Aprobado', scheduled_visit: '01-01-2030',
    uidvehicle: 'v1', uid_vehicle: 'v1', km: 5, id: 's1', nombre_servicio: 'CAMBIADO', estatus: false,
    uid_solicitud: 'sol1', uid_propuesta: 'p1', uid_servicio: 's1', puntuacion: 1, comentario: 'x', usuario: { uid: uid || 'ana' },
  });

  process.stdout.write('Sin sesión: 401 y nada cambia\n');
  for (const [ruta, [, campo]] of Object.entries(RUTAS)) {
    ok(RUTAS_SIEMPRE_ENFORCE.has(ruta) && ruta in POLITICA, `${ruta} está en la lista de rutas siempre cerradas`);
    for (const [nombre, variante, quien] of [
      ['sin sesión', ruta, null],
      ['sin sesión, en mayúsculas y con barra', ruta.toUpperCase() + '/', null],
      ['sesión inválida', ruta, 'Bearer no.es.valido'],
      ['panel antiguo (Bearer <uid>)', ruta, 'Bearer t1'],
    ]) {
      reiniciar();
      const antes = foto();
      const x = await llamar(variante, quien, cuerpo(campo, 't1'));
      ok(x.status === 401 && foto() === antes, `${ruta} ${nombre}: 401`, { status: x.status, data: x.data, cambio: foto() !== antes });
    }
  }

  process.stdout.write('Con sesión de otra persona: 403 y nada cambia\n');
  for (const [ruta, [, campo]] of Object.entries(RUTAS)) {
    if (!campo) continue; // el dueño lo comprueba el manejador: ver probar-permisos-solicitud y probar-resenas
    for (const [nombre, quien, valor] of [
      ['otro taller', 't2', 't1'],
      ['un conductor', 'ana', 't1'],
      ['sin decir de quién', 't2', undefined],
      ['dueño vacío', 't2', ''],
      ['dueño en forma de lista', 't2', ['t2']],
    ]) {
      reiniciar();
      const antes = foto();
      const x = await llamar(ruta, quien, cuerpo(campo, valor));
      ok(x.status === 403 && foto() === antes, `${ruta} ${nombre}: 403`, { status: x.status, data: x.data, cambio: foto() !== antes });
    }
  }

  process.stdout.write('Con su propia sesión: funciona como antes\n');
  reiniciar();
  let x = await llamar('/usuarios/updateScheduleDate', 't1', { uid: 't1', scheduled_visit: '15-12-2026' });
  ok(x.status === 200 && datos.Usuarios.t1.scheduled_visit === '15-12-2026' && !datos.Usuarios.t2.scheduled_visit, 'un taller propone su fecha de visita', { x, t1: datos.Usuarios.t1 });
  reiniciar();
  x = await llamar('/usuarios/UpdateUsuariosAll', 'ana', { uid: 'ana', token: 'TOKEN-NUEVO' });
  ok(x.status === 200 && datos.Usuarios.ana.token === 'TOKEN-NUEVO', 'una persona guarda su token de notificaciones', { x, ana: datos.Usuarios.ana });
  reiniciar();
  x = await llamar('/usuarios/updateScheduleDate', 'cert', { uid: 't2', scheduled_visit: '16-12-2026' });
  ok(x.status === 200 && datos.Usuarios.t2.scheduled_visit === '16-12-2026', 'el personal puede hacerlo por un taller', x);
  reiniciar();
  x = await llamar('/usuarios/saveUpdateNotificationUser', 'ana', { uiduser: 'ana' });
  ok(x.status !== 401 && x.status !== 403, 'con sesión propia la llamada llega al manejador (no la corta el control)', x);

  [console.log, console.warn, console.error] = g;
  srv.close();
  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
