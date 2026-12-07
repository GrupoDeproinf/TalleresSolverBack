// Lo que la regla de una ruta bloquearía no se lleva tokens de notificaciones
// ni contraseñas, tampoco en modo report. Usa Express de verdad (res.send con
// un objeto pasa por res.json) y una base en memoria: no toca nada real.
//   node scripts/probar-respuesta-privada.js            (modo report)
//   AUTH_MODE=enforce node scripts/probar-respuesta-privada.js
const path = require('path');
const http = require('http');

const MODO = (process.env.AUTH_MODE || 'report').toLowerCase();
process.env.AUTH_MODE = MODO;

const datos = {
  Usuarios: {
    'taller-1': { typeUser: 'Taller', status: 'En espera por aprobación', estado: 'Miranda', nombre: 'Uno', email: 'uno@x.test', token: 'TOKEN-1', password: 'clave', subscripcion_actual: { nombre: 'GRATIS', token: 'anidado' } },
    'taller-2': { typeUser: 'Taller', status: 'Aprobado', estado: 'Miranda', nombre: 'Dos', token: 'TOKEN-2', fcmToken: 'F2' },
    cert: { typeUser: 'Certificador' },
    ana: { typeUser: 'Cliente' },
  },
};
const campo = (o, r) => r.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
const consulta = (n, f = []) => ({
  where: (c, op, v) => consulta(n, [...f, [c, op, v]]),
  limit: () => consulta(n, f),
  get: async () => {
    const docs = Object.entries(datos[n] || {})
      .filter(([, d]) => f.every(([c, op, v]) => (op === 'in' ? v.includes(campo(d, c)) : campo(d, c) === v)))
      .map(([id, d]) => ({ id, data: () => d }));
    return { empty: docs.length === 0, size: docs.length, docs };
  },
});
const db = {
  collection: (n) => ({ ...consulta(n), doc: (id) => ({ id, get: async () => ({ id, exists: !!(datos[n] || {})[id], data: () => (datos[n] || {})[id] }) }) }),
};
const admin = { auth: () => ({ verifyIdToken: async (t) => ({ uid: t.replace(/^a\.b\./, '') }), getUser: async (uid) => ({ uid }) }) };
const bucket = { name: 'prueba', getFiles: async () => [[]], file: () => ({ save: async () => {}, delete: async () => {} }) };
require.cache[path.resolve(__dirname, '../src/firebase.js')] = { exports: { admin, db, bucket }, loaded: true, id: 'f' };
require.cache[require.resolve('firebase/auth')] = { exports: { getAuth: () => ({}), signInWithEmailAndPassword: async () => ({}) }, loaded: true, id: 'fa' };

const express = require('express');
const { autenticacion, quitarCamposPrivados } = require('../src/middlewares/auth');
const U = require('../src/services/usuarios.services');

const app = express();
app.use(express.json());
const r = express.Router();
r.use(autenticacion);
r.post('/getTalleres', U.getTalleres);
r.post('/authenticateUser', (req, res) => res.json({ userData: { token: 'PROPIO' }, customToken: 'C' }));
r.post('/texto', (req, res) => res.send('token: texto plano'));
app.use('/api/usuarios', r);

let fallos = 0;
const ok = (c, m, x) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) { fallos += 1; console.log('   ', JSON.stringify(x)); } };
const ENF = MODO === 'enforce';

(async () => {
  const w = console.warn; console.warn = () => {};
  const srv = http.createServer(app);
  await new Promise((ok2) => srv.listen(0, '127.0.0.1', ok2));
  const base = `http://127.0.0.1:${srv.address().port}/api/usuarios`;
  const llamar = async (ruta, quien, body) => {
    const res = await fetch(base + ruta, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(quien ? { Authorization: `Bearer a.b.${quien}` } : {}) }, body: JSON.stringify(body || {}) });
    const t = await res.text();
    let d; try { d = JSON.parse(t); } catch (e) { d = t; }
    return { status: res.status, data: d, crudo: t };
  };
  console.log(`Modo ${MODO}`);

  console.log('Función pura');
  const o = { a: 1, token: 'x', lista: [{ password: 'p', b: 2, dentro: { fcmToken: 'f', c: 3 } }], customToken: 'se queda' };
  const l = quitarCamposPrivados(o);
  ok(JSON.stringify(l) === JSON.stringify({ a: 1, lista: [{ b: 2, dentro: { c: 3 } }], customToken: 'se queda' }), 'quita las claves privadas a cualquier profundidad y nada más', l);
  ok(o.token === 'x' && o.lista[0].password === 'p', 'no modifica el original', o);
  ok(quitarCamposPrivados('texto') === 'texto' && quitarCamposPrivados(null) === null, 'texto y null pasan igual');

  console.log('Lista de talleres (ruta solo para personal)');
  let x = await llamar('/getTalleres', null, { todos: true });
  if (ENF) {
    ok(x.status === 401, 'sin sesión: 401', x);
  } else {
    ok(x.status === 200 && Array.isArray(x.data) && x.data.length === 2, 'sin sesión en report: responde la lista', x);
    ok(!/TOKEN-|clave|anidado|F2/.test(x.crudo), 'sin sesión: sin tokens ni contraseñas', x.crudo);
    ok(x.data[0].nombre === 'Uno' && x.data[0].email === 'uno@x.test' && x.data[0].subscripcion_actual.nombre === 'GRATIS', 'sin sesión: el resto de los datos sigue igual', x.data[0]);
  }
  x = await llamar('/getTalleres', 'ana', { todos: true });
  if (ENF) ok(x.status === 403, 'conductor: 403', x);
  else ok(x.status === 200 && !/TOKEN-|clave|F2/.test(x.crudo), 'conductor en report: sin tokens ni contraseñas', x.crudo);
  x = await llamar('/getTalleres', 'cert', { todos: true });
  ok(x.status === 200 && x.data.some((t) => t.token === 'TOKEN-1'), 'certificador con sesión: recibe todo, como antes', x.crudo);
  x = await llamar('/getTalleres', null, {});
  if (!ENF) ok(x.status === 200 && x.data.length === 1 && x.data[0].token === undefined, 'sin sesión, solo pendientes: sin token', x.crudo);

  console.log('Rutas que la regla permite');
  x = await llamar('/authenticateUser', null, {});
  ok(x.status === 200 && x.data.userData.token === 'PROPIO' && x.data.customToken === 'C', 'ruta pública: no se toca la respuesta', x);
  x = await llamar('/texto', null, {});
  ok(x.status === (ENF ? 401 : 200) && (ENF || x.data === 'token: texto plano'), 'respuesta de texto: no se altera', x);

  console.warn = w;
  srv.close();
  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
