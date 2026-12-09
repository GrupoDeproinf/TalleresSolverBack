// Borrar una cuenta (deleteUserFromAuth) solo lo hace su dueño con sesión
// verificable, o el personal; también en modo report. Un intento sin permiso
// no borra nada. Express de verdad y base en memoria: no toca nada real.
//   node scripts/probar-borrar-cuenta.js            (modo report)
//   AUTH_MODE=enforce node scripts/probar-borrar-cuenta.js
const path = require('path');
const http = require('http');

const MODO = (process.env.AUTH_MODE || 'report').toLowerCase();
process.env.AUTH_MODE = MODO;

const nuevaBase = () => ({
  Admins: { a1: { email: 'jefe@solvers.test' } },
  Usuarios: {
    ana: { typeUser: 'Cliente', nombre: 'Ana' },
    beto: { typeUser: 'Cliente', nombre: 'Beto' },
    taller: { typeUser: 'Taller', status: 'Aprobado', nombre: 'Taller' },
    cert: { typeUser: 'Certificador', nombre: 'Certificador' },
    // Cuenta antigua: el id de la ficha no es el uid de Auth.
    'ficha-vieja': { typeUser: 'Cliente', uid_auth: 'auth-viejo', nombre: 'Antigua' },
  },
});
let datos = nuevaBase();
let auth = new Set();
const reiniciar = () => { datos = nuevaBase(); auth = new Set(['ana', 'beto', 'taller', 'cert', 'auth-viejo']); };
const campo = (o, r) => r.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
const consulta = (n, f = []) => ({
  where: (c, op, v) => consulta(n, [...f, [c, op, v]]),
  limit: () => consulta(n, f),
  get: async () => {
    const docs = Object.entries(datos[n] || {})
      .filter(([, d]) => f.every(([c, op, v]) => (op === 'in' ? v.includes(campo(d, c)) : campo(d, c) === v)))
      .map(([id, d]) => ({ id, ref: refDe(n, id), data: () => d }));
    return { empty: docs.length === 0, size: docs.length, docs, forEach: (fn) => docs.forEach(fn) };
  },
});
const refDe = (n, id) => ({
  id,
  get: async () => ({ id, exists: !!(datos[n] || {})[id], data: () => (datos[n] || {})[id] }),
  update: async (c) => { datos[n][id] = { ...datos[n][id], ...c }; },
  delete: async () => { delete datos[n][id]; },
});
const db = { collection: (n) => ({ ...consulta(n), doc: (id) => refDe(n, id) }) };
const servicioAuth = () => ({
  verifyIdToken: async (t) => { if (!t.startsWith('a.b.')) throw new Error('token inválido'); const uid = t.replace(/^a\.b\./, ''); return uid === 'jefe' ? { uid, email: 'jefe@solvers.test' } : { uid }; },
  getUser: async (uid) => ({ uid }),
  deleteUser: async (uid) => { if (!auth.has(uid)) { const e = new Error('no existe'); e.code = 'auth/user-not-found'; throw e; } auth.delete(uid); },
});
const admin = { auth: servicioAuth };
const bucket = { name: 'prueba', getFiles: async () => [[]], file: () => ({ save: async () => {}, delete: async () => {} }) };
require.cache[path.resolve(__dirname, '../src/firebase.js')] = { exports: { admin, db, bucket }, loaded: true, id: 'f' };
require.cache[require.resolve('firebase/auth')] = { exports: { getAuth: () => ({}), signInWithEmailAndPassword: async () => ({}) }, loaded: true, id: 'fa' };
// usuarios.services usa firebase-admin directamente para borrar de Auth.
Object.defineProperty(require('firebase-admin'), 'auth', { value: servicioAuth, configurable: true });

const express = require('express');
const { autenticacion } = require('../src/middlewares/auth');
const U = require('../src/services/usuarios.services');

const app = express();
app.use(express.json());
// Montado igual que en src/app.js: el control va sobre /api, antes de las rutas.
app.use('/api', autenticacion);
const r = express.Router();
r.post('/deleteUserFromAuth', U.deleteUserFromAuth);
app.use('/api/usuarios', r);

let fallos = 0;
const ok = (c, m, x) => { process.stdout.write(`${c ? '✔' : '✘'} ${m}\n`); if (!c) { fallos += 1; process.stdout.write(`    ${JSON.stringify(x)}\n`); } };
const todoSigue = () => Object.keys(datos.Usuarios).length === 5 && auth.size === 5;

(async () => {
  const g = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = () => {};
  const srv = http.createServer(app);
  await new Promise((listo) => srv.listen(0, '127.0.0.1', listo));
  const base = `http://127.0.0.1:${srv.address().port}/api/usuarios`;
  const llamar = async (ruta, quien, body) => {
    const res = await fetch(base + ruta, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(quien ? { Authorization: quien.includes(' ') ? quien : `Bearer a.b.${quien}` } : {}) }, body: JSON.stringify(body || {}) });
    const t = await res.text();
    let d; try { d = JSON.parse(t); } catch (e) { d = t; }
    return { status: res.status, data: d };
  };
  process.stdout.write(`Modo ${MODO}\n`);

  process.stdout.write('Sin permiso: se bloquea siempre y no se borra nada\n');
  for (const [nombre, quien, cuerpo, esperado] of [
    ['sin sesión (app antigua) borra su cuenta', null, { uid: 'ana' }, 401],
    ['sin sesión borra la cuenta de un taller', null, { uid: 'taller' }, 401],
    ['sesión inválida', 'Bearer no.es.valido', { uid: 'ana' }, 401],
    ['panel antiguo (Bearer <uid>)', 'Bearer ana', { uid: 'ana' }, 401],
    ['un conductor borra a otro conductor', 'beto', { uid: 'ana' }, 403],
    ['un conductor borra a un taller', 'beto', { uid: 'taller' }, 403],
    ['un taller borra a un conductor', 'taller', { uid: 'ana' }, 403],
    ['con sesión pero sin decir qué cuenta', 'ana', {}, 403],
    ['con sesión y uid vacío', 'ana', { uid: '' }, 403],
  ]) {
    reiniciar();
    const x = await llamar('/deleteUserFromAuth', quien, cuerpo);
    ok(x.status === esperado && todoSigue(), `${nombre}: ${esperado} y nada se borra`, { x, usuarios: Object.keys(datos.Usuarios), auth: [...auth] });
  }
  for (const variante of ['/DELETEUSERFROMAUTH', '/deleteuserfromauth/', '/DeleteUserFromAuth']) {
    reiniciar();
    const x = await llamar(variante, null, { uid: 'ana' });
    ok((x.status === 401 || x.status === 404) && todoSigue(), `variante ${variante} sin sesión: ${x.status} y nada se borra`, x);
  }

  process.stdout.write('Con permiso: funciona como antes\n');
  reiniciar();
  let x = await llamar('/deleteUserFromAuth', 'ana', { uid: 'ana' });
  ok(x.status === 200 && !datos.Usuarios.ana && !auth.has('ana'), 'un conductor borra su propia cuenta: 200, sin ficha y sin acceso', { x, usuarios: Object.keys(datos.Usuarios), auth: [...auth] });
  ok(!!datos.Usuarios.beto && auth.has('beto') && Object.keys(datos.Usuarios).length === 4, 'las demás cuentas siguen intactas', Object.keys(datos.Usuarios));

  reiniciar();
  x = await llamar('/deleteUserFromAuth', 'taller', { uid: 'taller' });
  ok(x.status === 200 && !datos.Usuarios.taller && !auth.has('taller'), 'un taller borra su propia cuenta', x);

  reiniciar();
  x = await llamar('/deleteUserFromAuth', 'jefe', { uid: 'beto' });
  ok(x.status === 200 && !datos.Usuarios.beto && !auth.has('beto'), 'el personal puede borrar una cuenta', x);

  process.stdout.write('Cuenta antigua (la ficha no usa el uid de Auth)\n');
  reiniciar();
  x = await llamar('/deleteUserFromAuth', 'auth-viejo', { uid: 'auth-viejo' });
  ok(x.status === 200 && !auth.has('auth-viejo'), 'con su uid de Auth: la regla lo permite y pierde el acceso', { x, auth: [...auth] });
  // Pendiente conocido (no es de este cambio): el servicio borra Usuarios/{uid
  // de Auth}, que en estas cuentas no es su ficha, así que la ficha se queda.
  ok(!!datos.Usuarios['ficha-vieja'], 'PENDIENTE CONOCIDO: su ficha no se borra (se corrige aparte)', Object.keys(datos.Usuarios));
  reiniciar();
  x = await llamar('/deleteUserFromAuth', 'auth-viejo', { uid: 'ficha-vieja' });
  ok(x.status === 404 && auth.has('auth-viejo') && !!datos.Usuarios['ficha-vieja'], 'PENDIENTE CONOCIDO: con el id de su ficha (lo que manda la app) responde 404 y no borra nada', { x, auth: [...auth] });
  reiniciar();
  x = await llamar('/deleteUserFromAuth', 'auth-viejo', { uid: 'ana' });
  ok(x.status === 403 && todoSigue(), 'una cuenta antigua tampoco borra la de otro: 403', x);

  [console.log, console.warn, console.error] = g;
  srv.close();
  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
