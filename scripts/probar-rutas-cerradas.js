// Cuatro rutas que se bloquean siempre sin permiso, también en modo report:
// la lista de todos los usuarios (GetUsers), reasignar categorías
// (asociarCategoriasDesdeServicios), reportar un pago (ReportarPagoData) y
// borrar un servicio (deleteService). Un intento sin permiso no lee ni
// escribe nada. Express de verdad y base en memoria: no toca nada real.
//   node scripts/probar-rutas-cerradas.js            (modo report)
//   AUTH_MODE=enforce node scripts/probar-rutas-cerradas.js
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
  create: async (c) => { if ((datos[n] || {})[id]) { const e = new Error('6 ALREADY_EXISTS'); e.code = 6; throw e; } poner(n, id, c); },
  delete: async () => { delete datos[n][id]; },
});
// Transacción simple: lee, junta las escrituras y las aplica al final.
const transaccion = async (fn) => {
  const ops = [];
  const tx = {
    get: (x) => x.get(),
    create: (r, c) => ops.push(() => r.create(c)),
    update: (r, c) => ops.push(() => r.update(c)),
    set: (r, c) => ops.push(() => r.set(c)),
    delete: (r) => ops.push(() => r.delete()),
  };
  const out = await fn(tx);
  for (const o of ops) await o();
  return out;
};
const db = {
  runTransaction: transaccion,
  collection: (n) => ({
    ...consulta(n),
    doc: (id) => {
      if (id === undefined) { sec += 1; return refDe(n, `nuevo${sec}`); }
      if (typeof id !== 'string' || !id) throw new Error('id de documento inválido');
      return refDe(n, id);
    },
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
// Sin red: la copia de la tasa del día no hace falta aquí.
require('../src/services/tasaBcv').fotoParaPago = async () => ({});

const express = require('express');
const { autenticacion, RUTAS_SIEMPRE_ENFORCE } = require('../src/middlewares/auth');
const U = require('../src/services/usuarios.services');

const app = express();
app.use(express.json());
// Montado igual que en src/app.js: el control va sobre /api, antes de las rutas.
app.use('/api', autenticacion);
const r = express.Router();
r.get('/GetUsers', U.getUsuarios);
r.post('/asociarCategoriasDesdeServicios', U.asociarCategoriasDesdeServicios);
r.post('/ReportarPagoData', U.ReportarPagoData);
r.post('/deleteService', U.deleteService);
app.use('/api/usuarios', r);

let fallos = 0;
const ok = (c, m, x) => { process.stdout.write(`${c ? '✔' : '✘'} ${m}\n`); if (!c) { fallos += 1; process.stdout.write(`    ${JSON.stringify(x).slice(0, 600)}\n`); } };

(async () => {
  const g = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = () => {};
  const srv = http.createServer(app);
  await new Promise((listo) => srv.listen(0, '127.0.0.1', listo));
  const base = `http://127.0.0.1:${srv.address().port}/api/usuarios`;
  const llamar = async (metodo, ruta, quien, body) => {
    const res = await fetch(base + ruta, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', ...(quien ? { Authorization: quien.includes(' ') ? quien : `Bearer a.b.${quien}` } : {}) },
      ...(metodo === 'GET' ? {} : { body: JSON.stringify(body || {}) }),
    });
    const t = await res.text();
    let d; try { d = JSON.parse(t); } catch (e) { d = t; }
    return { status: res.status, data: d, texto: t };
  };
  process.stdout.write(`Modo ${MODO}\n`);
  for (const ruta of ['/usuarios/GetUsers', '/usuarios/asociarCategoriasDesdeServicios', '/usuarios/ReportarPagoData', '/usuarios/deleteService']) {
    ok(RUTAS_SIEMPRE_ENFORCE.has(ruta), `${ruta} está en la lista de rutas siempre cerradas`);
  }
  const pago = (uid) => ({ uid, paymentMethod: 'Zelle', nombre: 'Oro', amount: 10, vigencia: '30', cant_services: '10', cod_ref: '123' });

  process.stdout.write('Sin permiso: se bloquea y no cambia nada\n');
  const SIN = null;
  for (const [nombre, metodo, ruta, quien, cuerpo, esperado] of [
    ['lista de usuarios sin sesión', 'GET', '/GetUsers', SIN, null, 401],
    ['lista de usuarios con sesión inválida', 'GET', '/GetUsers', 'Bearer no.es.valido', null, 401],
    ['lista de usuarios con panel antiguo (Bearer <uid>)', 'GET', '/GetUsers', 'Bearer cert', null, 401],
    ['lista de usuarios como conductor', 'GET', '/GetUsers', 'ana', null, 403],
    ['lista de usuarios como taller', 'GET', '/GetUsers', 't1', null, 403],
    ['lista de usuarios, variante /GETUSERS', 'GET', '/GETUSERS', SIN, null, 401],
    ['lista de usuarios, variante /getusers/', 'GET', '/getusers/', SIN, null, 401],
    ['reasignar categorías sin sesión', 'POST', '/asociarCategoriasDesdeServicios', SIN, {}, 401],
    ['reasignar categorías como taller', 'POST', '/asociarCategoriasDesdeServicios', 't1', { uid_taller: 't1' }, 403],
    ['reasignar categorías como conductor', 'POST', '/asociarCategoriasDesdeServicios', 'ana', {}, 403],
    ['reportar pago sin sesión a nombre de un taller', 'POST', '/ReportarPagoData', SIN, pago('t1'), 401],
    ['reportar pago sin sesión, variante en mayúsculas', 'POST', '/REPORTARPAGODATA', SIN, pago('t1'), 401],
    ['reportar pago a nombre de otro taller', 'POST', '/ReportarPagoData', 't2', pago('t1'), 403],
    ['reportar pago de otro taller poniendo el uid propio en la dirección', 'POST', '/ReportarPagoData?uid=t2', 't2', pago('t1'), 403],
    ['reportar pago como conductor a nombre de un taller', 'POST', '/ReportarPagoData', 'ana', pago('t1'), 403],
    ['reportar pago sin decir de qué taller', 'POST', '/ReportarPagoData', 't1', { ...pago('t1'), uid: undefined }, 403],
    ['reportar pago con uid vacío', 'POST', '/ReportarPagoData', 't1', pago(''), 403],
    ['reportar pago con uid en forma de lista', 'POST', '/ReportarPagoData', 't1', pago(['t1']), 403],
    ['reportar pago con uid en forma de objeto', 'POST', '/ReportarPagoData', 't1', pago({ a: 't1' }), 403],
    ['borrar servicio sin sesión', 'POST', '/deleteService', SIN, { id: 's1', uid_taller: 't1' }, 401],
    ['borrar servicio sin sesión, variante /deleteservice', 'POST', '/deleteservice', SIN, { id: 's1', uid_taller: 't1' }, 401],
    ['borrar servicio diciendo ser otro taller', 'POST', '/deleteService', 't2', { id: 's1', uid_taller: 't1' }, 403],
    ['borrar el servicio de otro taller con su propio uid', 'POST', '/deleteService', 't2', { id: 's1', uid_taller: 't2' }, 403],
    ['borrar servicio como conductor', 'POST', '/deleteService', 'ana', { id: 's1', uid_taller: 'ana' }, 403],
    ['borrar servicio sin decir el taller', 'POST', '/deleteService', 't1', { id: 's1' }, 403],
  ]) {
    reiniciar();
    const antes = foto();
    const x = await llamar(metodo, ruta, quien, cuerpo);
    const sinDatos = !x.texto.includes('ana@x.com') && !x.texto.includes('0414');
    ok(x.status === esperado && foto() === antes && sinDatos, `${nombre}: ${esperado}, nada cambia y no salen datos`, { status: x.status, data: x.data, cambio: foto() !== antes });
  }

  process.stdout.write('Con permiso: funciona como antes\n');
  reiniciar();
  let x = await llamar('GET', '/GetUsers', 'cert');
  ok(x.status === 200 && Array.isArray(x.data) && x.data.length === 4, 'el certificador recibe la lista de usuarios', x);
  x = await llamar('GET', '/GetUsers', 'jefe');
  ok(x.status === 200 && Array.isArray(x.data) && x.data.length === 4, 'el administrador recibe la lista de usuarios', x);

  reiniciar();
  x = await llamar('POST', '/asociarCategoriasDesdeServicios', 'jefe', { dryRun: true });
  ok(x.status === 200, 'el administrador puede simular la reasignación de categorías', x);

  reiniciar();
  x = await llamar('POST', '/ReportarPagoData', 't1', pago('t1'));
  const subs = Object.values(datos.Subscripciones);
  ok(x.status === 201 && subs.length === 1 && subs[0].taller_uid === 't1' && subs[0].status === 'Por Aprobar', 'un taller reporta su propio pago: 201 y queda por aprobar', { x, subs });
  ok(datos.Usuarios.t1.subscripcion_actual.status === 'Por Aprobar' && datos.Servicios.s1.estatus === false, 'su plan y sus servicios quedan como hasta ahora (por aprobar)', datos.Usuarios.t1);
  ok(datos.Usuarios.t2.subscripcion_actual.status === 'Aprobado' && datos.Servicios.s2.estatus === true, 'el otro taller no se toca', datos.Usuarios.t2);

  reiniciar();
  x = await llamar('POST', '/ReportarPagoData', 'jefe', pago('t1'));
  ok(x.status === 201 && Object.values(datos.Subscripciones).length === 1, 'el personal puede registrar el pago de un taller', x);

  reiniciar();
  x = await llamar('POST', '/deleteService', 't1', { id: 's1', uid_taller: 't1' });
  ok(x.status === 200 && !datos.Servicios.s1 && !!datos.Servicios.s2, 'un taller borra su propio servicio y solo ese', { x, servicios: Object.keys(datos.Servicios) });

  reiniciar();
  x = await llamar('POST', '/deleteService', 'jefe', { id: 's2', uid_taller: 't2' });
  ok(x.status === 200 && !datos.Servicios.s2 && !!datos.Servicios.s1, 'el personal puede borrar un servicio', x);

  [console.log, console.warn, console.error] = g;
  srv.close();
  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
