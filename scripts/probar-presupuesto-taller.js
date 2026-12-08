// Presupuestos (savePropuesta) y aviso a certificadores
// (notificarCertificadores): exigen sesión también en modo report; el
// presupuesto se guarda siempre a nombre del taller de la sesión y el aviso
// solo lo manda un taller o el personal. Express de verdad y base en memoria:
// no toca nada real.
//   node scripts/probar-presupuesto-taller.js            (modo report)
//   AUTH_MODE=enforce node scripts/probar-presupuesto-taller.js
const path = require('path');
const http = require('http');

const MODO = (process.env.AUTH_MODE || 'report').toLowerCase();
process.env.AUTH_MODE = MODO;

const nuevaBase = () => ({
  Usuarios: {
    ana: { typeUser: 'Cliente', nombre: 'Ana', token: 'TOKEN-ANA' },
    t1: { typeUser: 'Taller', status: 'Aprobado', nombre: 'Taller Uno' },
    t2: { typeUser: 'Taller', status: 'Aprobado', nombre: 'Taller Dos' },
    t3: { typeUser: 'Taller', status: 'Aprobado', nombre: 'Taller Tres' },
    cert: { typeUser: 'Certificador', nombre: 'Certificador', token: 'TOKEN-CERT' },
    cert2: { typeUser: 'Certificador', nombre: 'Otro certificador', token: 'TOKEN-CERT2' },
    // Cuenta antigua: el id de la ficha no es el uid de Auth.
    pend: { typeUser: 'Taller', status: 'En espera por aprobación', nombre: 'Taller Pendiente' },
    pendsin: { typeUser: 'Taller', status: 'En espera por aprobación', nombre: '' },
    docs: { typeUser: 'Taller', status: 'En espera de documentos', nombre: 'Taller Docs' },
    sinnombre: { typeUser: 'Taller', status: 'Aprobado', nombre: '  ' },
    'ficha-vieja': { typeUser: 'Taller', status: 'Aprobado', uid_auth: 'auth-viejo', nombre: 'Taller Antiguo' },
  },
  Admins: { a1: { email: 'jefe@solvers.com' } },
  Solicitudes: {
    abierta: { uid_usuario: 'ana', uid_taller: '', status: 'Pendiente', codigo_solicitud: 'S-000001', numero_solicitud: 1 },
    directa: { uid_usuario: 'ana', uid_taller: 't1', status: 'Pendiente' },
    'de-t3': { uid_usuario: 't3', uid_taller: '', status: 'Pendiente' },
  },
  Propuestas: {},
});
let datos = nuevaBase();
let sec = 0;
let fallaFicha = null;
const fallaTrasSesion = 1;
const reiniciar = () => { datos = nuevaBase(); enviados = []; };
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
  get: async () => {
    if (n === 'Usuarios' && fallaFicha === id && fallaTrasSesion > 0) throw new Error('fallo simulado');
    return { id, exists: !!(datos[n] || {})[id], ref: refDe(n, id), data: () => (datos[n] || {})[id] };
  },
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
let enviados = [];
const mensajeria = () => ({
  send: async (m) => { enviados.push(m); return 'ok'; },
  sendEach: async (ms) => { enviados.push(...ms); return { responses: ms.map(() => ({ success: true })) }; },
});
const servicioAuth = () => ({
  verifyIdToken: async (t) => {
    if (!t.startsWith('a.b.')) throw new Error('token inválido');
    const uid = t.replace(/^a\.b\./, '');
    return uid === 'jefe' ? { uid, email: 'jefe@solvers.com' } : { uid };
  },
  getUser: async (uid) => ({ uid }),
});
const admin = { auth: servicioAuth, messaging: mensajeria, firestore: { Timestamp: { now: ahora, fromMillis: (ms) => ({ toMillis: () => ms }) }, FieldValue: { delete: () => undefined } } };
const bucket = { name: 'prueba', getFiles: async () => [[]], file: () => ({ save: async () => {}, delete: async () => {} }) };
require.cache[path.resolve(__dirname, '../src/firebase.js')] = { exports: { admin, db, bucket }, loaded: true, id: 'f' };
require.cache[require.resolve('firebase/auth')] = { exports: { getAuth: () => ({}), signInWithEmailAndPassword: async () => ({}) }, loaded: true, id: 'fa' };
const fa = require('firebase-admin');
Object.defineProperty(fa, 'auth', { value: servicioAuth, configurable: true });
Object.defineProperty(fa, 'messaging', { value: mensajeria, configurable: true });
Object.defineProperty(fa, 'firestore', { value: Object.assign(() => db, admin.firestore), configurable: true });

const express = require('express');
const { autenticacion, RUTAS_SIEMPRE_ENFORCE } = require('../src/middlewares/auth');
const U = require('../src/services/usuarios.services');

const app = express();
app.use(express.json());
// Montado igual que en src/app.js: el control va sobre /api, antes de las rutas.
app.use('/api', autenticacion);
const r = express.Router();
r.post('/savePropuesta', U.savePropuesta);
r.post('/notificarCertificadores', U.notificarCertificadores);
app.use('/api/usuarios', r);

let fallos = 0;
const ok = (c, m, x) => { process.stdout.write(`${c ? '✔' : '✘'} ${m}\n`); if (!c) { fallos += 1; process.stdout.write(`    ${JSON.stringify(x).slice(0, 700)}\n`); } };

(async () => {
  const g = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = () => {};
  const srv = http.createServer(app);
  await new Promise((listo) => srv.listen(0, '127.0.0.1', listo));
  const base = `http://127.0.0.1:${srv.address().port}/api/usuarios`;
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
  for (const ruta of ['/usuarios/savePropuesta', '/usuarios/notificarCertificadores']) {
    ok(RUTAS_SIEMPRE_ENFORCE.has(ruta), `${ruta} está en la lista de rutas siempre cerradas`);
  }
  // Lo que manda la app: la solicitud tal cual + estado + taller + precio.
  const cot = (sol, uidTaller, extra) => ({ uid_solicitud: sol, uid_usuario: 'ana', nombre_solicitud: 'Frenos', status: 'Cotizado', uid_taller: uidTaller, nombre_taller: 'Nombre del body', precio_estimado: '50', tiempo_estimado: '1 día', comentario: 'ok', ...extra });
  const propuestas = () => Object.values(datos.Propuestas);

  process.stdout.write('Presupuesto sin permiso: se bloquea, no se guarda y no sale aviso\n');
  for (const [nombre, quien, cuerpo, esperado, ruta] of [
    ['sin sesión (app antigua)', null, cot('abierta', 't1'), 401],
    ['sin sesión, ruta en mayúsculas', null, cot('abierta', 't1'), 401, '/SAVEPROPUESTA'],
    ['sesión inválida', 'Bearer no.es.valido', cot('abierta', 't1'), 401],
    ['panel antiguo (Bearer <uid>)', 'Bearer t1', cot('abierta', 't1'), 401],
    ['un conductor cotiza a nombre de un taller', 'ana', cot('de-t3', 't1'), 403],
    ['un conductor cotiza con su propio uid', 'ana', cot('de-t3', 'ana'), 403],
    ['un taller sin aprobar', 'pend', cot('abierta', 'pend'), 403],
    ['un taller cuya ficha no tiene nombre', 'sinnombre', cot('abierta', 'sinnombre'), 403],
    ['una cuenta con sesión pero sin ficha', 'fantasma', cot('abierta', 'fantasma'), 403],
    ['un taller cotiza una solicitud dirigida a otro taller', 't2', cot('directa', 't2'), 403],
    ['un taller cotiza una solicitud dirigida a otro, diciendo ser ese otro', 't2', cot('directa', 't1'), 403],
  ]) {
    reiniciar();
    const antes = foto();
    const x = await llamar(ruta || '/savePropuesta', quien, cuerpo);
    ok(x.status === esperado && foto() === antes && enviados.length === 0, `${nombre}: ${esperado}, nada se guarda`, { x, propuestas: propuestas(), enviados });
  }
  reiniciar();
  let antes = foto();
  let x = await llamar('/SAVEPROPUESTA/', null, cot('abierta', 't1'));
  ok(x.status === 401 && foto() === antes, 'sin sesión, variante /SAVEPROPUESTA/: 401 y nada se guarda', x);
  reiniciar();
  antes = foto();
  x = await llamar('/savePropuesta', 't3', cot('de-t3', 't3'));
  ok(x.status === 400 && foto() === antes, 'un taller no cotiza lo que pidió él mismo: 400, como antes', x);
  reiniciar();
  x = await llamar('/savePropuesta', 't1', cot('no-existe', 't1'));
  ok(x.status === 404 && propuestas().length === 0, 'solicitud que no existe: 404, como antes', x);
  x = await llamar('/savePropuesta', 't1', { status: 'Cotizado' });
  ok(x.status === 400 && propuestas().length === 0, 'sin solicitud: 400, como antes', x);

  for (const malo of ['Aceptada', 'Aprobado', '', 5, { a: 1 }]) {
    reiniciar();
    antes = foto();
    x = await llamar('/savePropuesta', 't1', cot('abierta', 't1', { status: malo }));
    ok(x.status === 400 && foto() === antes && enviados.length === 0, `tipo de respuesta no admitido (${JSON.stringify(malo)}): 400 y nada se guarda`, x);
  }
  // Si no se puede leer la ficha del taller no se guarda nada.
  reiniciar();
  antes = foto();
  fallaFicha = 't1';
  x = await llamar('/savePropuesta', 't1', cot('abierta', 't1'));
  fallaFicha = null;
  ok(x.status === 503 && foto() === antes && enviados.length === 0, 'si falla la lectura de la ficha del taller: 503 y nada se guarda', x);

  process.stdout.write('Presupuesto con permiso\n');
  reiniciar();
  x = await llamar('/savePropuesta', 't1', cot('abierta', 't1'));
  let p = propuestas()[0] || {};
  ok(x.status === 201 && propuestas().length === 1 && p.uid_taller === 't1' && p.id === x.data.id, 'un taller cotiza una solicitud abierta: 201 y queda a su nombre', { x, p });
  ok(p.nombre_taller === 'Taller Uno' && p.precio_estimado === '50' && p.status === 'Cotizado' && p.codigo_solicitud === 'S-000001' && p.uid_usuario === 'ana', 'lleva el nombre de su ficha, el precio y el número de la solicitud', p);
  ok(enviados.length === 1 && enviados[0].token === 'TOKEN-ANA', 'el conductor recibe el aviso, como antes', enviados);

  reiniciar();
  x = await llamar('/savePropuesta', 't2', cot('abierta', 't1', { id: 'inventado', uid_usuario: 't3', codigo_solicitud: 'S-999999' }));
  p = propuestas()[0] || {};
  ok(x.status === 201 && propuestas().length === 1 && p.uid_taller === 't2' && p.nombre_taller === 'Taller Dos' && p.id === x.data.id, 'un taller que dice ser otro: el presupuesto queda a SU nombre, no al del otro', { x, p });
  ok(!propuestas().some((q) => q.uid_taller === 't1'), 'no existe ningún presupuesto a nombre del taller suplantado', propuestas());
  ok(p.uid_usuario === 'ana' && p.codigo_solicitud === 'S-000001' && p.uid_solicitud === 'abierta', 'el conductor y el número son los de la solicitud real, no los del envío', p);

  reiniciar();
  x = await llamar('/savePropuesta', 't1', cot('directa', 't1'));
  ok(x.status === 201 && (propuestas()[0] || {}).uid_taller === 't1', 'el taller al que va dirigida la solicitud la cotiza', x);

  reiniciar();
  x = await llamar('/savePropuesta', 't1', cot('abierta', undefined));
  ok(x.status === 201 && (propuestas()[0] || {}).uid_taller === 't1', 'sin uid_taller en el envío: se pone el de la sesión', propuestas());

  reiniciar();
  x = await llamar('/savePropuesta', 'auth-viejo', cot('abierta', 'ficha-vieja'));
  p = propuestas()[0] || {};
  ok(x.status === 201 && p.uid_taller === 'ficha-vieja' && p.nombre_taller === 'Taller Antiguo', 'cuenta antigua: queda con el id de su ficha', { x, p });

  reiniciar();
  x = await llamar('/savePropuesta', 'cert', cot('abierta', 't2'));
  p = propuestas()[0] || {};
  ok(x.status === 201 && p.uid_taller === 't2' && p.nombre_taller === 'Nombre del body', 'el personal puede registrarlo por un taller', { x, p });

  reiniciar();
  x = await llamar('/savePropuesta', 't1', cot('abierta', 't1', { status: 'Rechazada' }));
  ok(x.status === 201 && (propuestas()[0] || {}).status === 'Rechazada' && enviados.length === 0, 'rechazar una solicitud sigue funcionando (sin aviso)', { x, enviados });
  reiniciar();
  x = await llamar('/savePropuesta', 't1', cot('abierta', 't1', { status: 'inspeccion', comentario: 'hay que verlo' }));
  ok(x.status === 201 && (propuestas()[0] || {}).status === 'inspeccion' && enviados.length === 1, 'pedir inspección sigue funcionando (con aviso al conductor)', { x, enviados });

  process.stdout.write('Aviso a certificadores\n');
  for (const [nombre, quien, esperado] of [
    ['sin sesión', null, 401],
    ['sesión inválida', 'Bearer no.es.valido', 401],
    ['un conductor', 'ana', 403],
    ['un taller ya aprobado (no está esperando revisión)', 't1', 403],
    ['un taller en revisión cuya ficha no tiene nombre', 'pendsin', 403],
    ['una cuenta con sesión pero sin ficha', 'fantasma', 403],
  ]) {
    reiniciar();
    x = await llamar('/notificarCertificadores', quien, { nombre_taller: 'Spam' });
    ok(x.status === esperado && enviados.length === 0, `${nombre}: ${esperado} y no sale ningún aviso`, { x, enviados });
  }
  reiniciar();
  x = await llamar('/NOTIFICARCERTIFICADORES', null, { nombre_taller: 'Spam' });
  ok(x.status === 401 && enviados.length === 0, 'sin sesión, ruta en mayúsculas: 401 y no sale ningún aviso', x);
  reiniciar();
  x = await llamar('/notificarCertificadores', 'pend', { nombre_taller: 'Texto que no es mi nombre' });
  ok(x.status === 200 && x.data.enviados === 2 && enviados.length === 2 && enviados.every((m) => m.notification.body.includes('Taller Pendiente') && !m.notification.body.includes('Texto que no')), 'un taller que espera revisión: llega a los certificadores con el nombre de su ficha', { x, enviados });
  reiniciar();
  x = await llamar('/notificarCertificadores', 'docs', {});
  ok(x.status === 200 && enviados.length === 2 && enviados[0].notification.body.includes('Taller Docs'), 'un taller que espera documentos: también', { x, enviados });
  reiniciar();
  x = await llamar('/notificarCertificadores', 'jefe', { nombre_taller: 'Taller Nuevo' });
  ok(x.status === 200 && enviados.length === 2 && enviados[0].notification.body.includes('Taller Nuevo'), 'el personal puede mandarlo', { x, enviados });

  [console.log, console.warn, console.error] = g;
  srv.close();
  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
