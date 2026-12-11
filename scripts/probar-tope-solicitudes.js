// Tope de 3 solicitudes esperando presupuesto por conductor (decisión del
// 10 dic 2026). Base en memoria, nada real.
//   node scripts/probar-tope-solicitudes.js
const path = require('path');
process.env.AUTH_MODE = 'off';

const datos = { Usuarios: {}, Servicios: {}, Solicitudes: {}, SolicitudesTraza: {}, Contadores: {} };
const campo = (o, r) => r.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
const consulta = (n, f = []) => ({
  where: (c, op, v) => consulta(n, [...f, [c, op, v]]),
  limit: () => consulta(n, f),
  orderBy: () => consulta(n, f),
  get: async () => {
    const docs = Object.entries(datos[n] || {})
      .filter(([, d]) => f.every(([c, op, v]) => (op === 'in' ? v.includes(campo(d, c)) : op === 'array-contains' ? (campo(d, c) || []).includes(v) : campo(d, c) === v)))
      .map(([id, d]) => ({ id, ref: refDe(n, id), data: () => d }));
    return { empty: docs.length === 0, size: docs.length, docs, forEach: (fn) => docs.forEach(fn) };
  },
});
const refDe = (n, id) => ({
  id,
  get: async () => ({ id, exists: !!(datos[n] || {})[id], data: () => (datos[n] || {})[id] }),
  update: async (c) => { datos[n][id] = { ...datos[n][id], ...c }; },
  set: async (c) => { (datos[n] = datos[n] || {})[id] = c; },
});
let sec = 0;
const db = {
  collection: (n) => ({ ...consulta(n), doc: (id) => refDe(n, id), add: async (d) => { sec += 1; const id = `sol${sec}`; (datos[n] = datos[n] || {})[id] = d; return refDe(n, id); } }),
  runTransaction: async (fn) => fn({ get: (r) => r.get(), set: (r, u) => r.set(u), update: (r, u) => r.update(u) }),
};
const admin = {
  firestore: Object.assign(() => ({}), { Timestamp: { now: () => ({ toMillis: () => 1 }) }, FieldPath: { documentId: () => '__id' }, FieldValue: { increment: (x) => x } }),
  messaging: () => ({ send: async () => 'ok' }),
  auth: () => ({}),
};
const bucket = { name: 'prueba', getFiles: async () => [[]], file: () => ({ save: async () => {}, delete: async () => {} }) };
require.cache[path.resolve(__dirname, '../src/firebase.js')] = { exports: { admin, db, bucket }, loaded: true, id: 'f' };
require.cache[require.resolve('firebase/auth')] = { exports: { getAuth: () => ({}), signInWithEmailAndPassword: async () => ({}) }, loaded: true, id: 'fa' };
const real = require('firebase-admin');
Object.defineProperty(real, 'messaging', { value: admin.messaging, configurable: true });
const U = require('../src/services/usuarios.services');

const enviar = (sesion) => new Promise((resolve) => {
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { resolve({ status: this.statusCode, data: d }); }, send(d) { resolve({ status: this.statusCode, data: d }); } };
  U.saveSolicitud({ body: { descripcion: 'Frenos chillan', vehiculo: { id: 'v1' }, categoriaId: 'cat', uid_usuario: 'ana', latitude: 10.5, longitude: -66.9 }, sesion }, res);
});
let fallos = 0;
const ok = (c, m, x) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) { fallos += 1; console.log('   ', JSON.stringify(x)); } };

(async () => {
  const silencio = console.log; const avisos = console.warn;
  const callar = () => { console.log = () => {}; console.warn = () => {}; };
  const hablar = () => { console.log = silencio; console.warn = avisos; };
  const yo = { uid: 'ana', rol: 'Cliente' };
  callar();
  const r = [];
  for (let i = 0; i < 4; i += 1) r.push(await enviar(yo));
  hablar();
  ok(r.slice(0, 3).every((x) => x.status === 201 || x.status === 200), 'las 3 primeras se guardan', r.slice(0, 3).map((x) => x.status));
  ok(r[3].status === 409 && r[3].data.limite_solicitudes === true && /3 solicitudes/.test(r[3].data.error), 'la cuarta se rechaza con un mensaje claro', r[3]);
  ok(Object.keys(datos.Solicitudes).length === 3, 'no se guardó la cuarta');

  const una = Object.keys(datos.Solicitudes)[0];
  datos.Solicitudes[una].status = 'Cancelado';
  callar(); let x = await enviar(yo); hablar();
  ok(x.status === 201 || x.status === 200, 'al cancelar una, se puede pedir otra', x.status);

  callar(); x = await enviar({ uid: 'jefe', rol: 'Admin' }); hablar();
  ok(x.status === 201 || x.status === 200, 'el personal no tiene tope', x.status);

  // Solo falla el conteo: es la primera consulta con dos filtros a Solicitudes.
  const original = db.collection;
  let primera = true;
  db.collection = (n) => {
    const c = original(n);
    if (n !== 'Solicitudes') return c;
    return { ...c, where: (...a) => { const q = c.where(...a); return { ...q, where: (...b) => { const q2 = q.where(...b); return { ...q2, get: async () => { if (primera) { primera = false; throw new Error('sin índice'); } return q2.get(); } }; } }; } };
  };
  callar(); x = await enviar(yo); hablar();
  ok(x.status === 201 || x.status === 200, 'si no se puede contar, deja pasar (tope suave)', x.status);

  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
