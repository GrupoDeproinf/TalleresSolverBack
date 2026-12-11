// Traza del envío de una solicitud: candidatos, con notificaciones y respuesta
// de Firebase a cada aviso, sin guardar tokens. Base en memoria, nada real.
//   node scripts/probar-traza-solicitud.js
const path = require('path');
process.env.AUTH_MODE = 'off';

const APROB = { typeUser: 'Taller', status: 'Aprobado', subscripcion_actual: { status: 'Aprobado' }, categoriasUids: ['cat'] };
const nuevaBase = () => ({
  Usuarios: {
    cerca1: { ...APROB, nombre: 'Cerca con token', lat: 10.5, lng: -66.9, token: 'TOK-OK' },
    cerca2: { ...APROB, nombre: 'Cerca sin token', lat: 10.501, lng: -66.9, token: '' },
    cerca3: { ...APROB, nombre: 'Cerca token vencido', lat: 10.502, lng: -66.9, token: 'TOK-MALO' },
    lejos: { ...APROB, nombre: 'Lejos', lat: 8.0, lng: -70.0, token: 'TOK-LEJOS' },
    sinubic: { ...APROB, nombre: 'Sin ubicación', token: 'TOK-X' },
    vencido: { ...APROB, nombre: 'Plan vencido', lat: 10.5, lng: -66.9, token: 'TOK-V', subscripcion_actual: { status: 'Vencido' } },
    otracat: { ...APROB, nombre: 'Otra categoría', lat: 10.5, lng: -66.9, token: 'TOK-O', categoriasUids: ['otra'] },
  },
  Servicios: {},
  Solicitudes: {},
  SolicitudesTraza: {},
  Contadores: {},
});
let datos = nuevaBase();
let fallarTraza = false;
const pushes = [];
const campo = (o, r) => r.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
const ID = { __id: true };
const consulta = (n, f = []) => ({
  where: (c, op, v) => consulta(n, [...f, [c, op, v]]),
  limit: () => consulta(n, f),
  orderBy: () => consulta(n, f),
  get: async () => {
    const docs = Object.entries(datos[n] || {})
      .filter(([id, d]) => f.every(([c, op, v]) => {
        const x = c === ID ? id : campo(d, c);
        if (op === 'in') return v.includes(x);
        if (op === 'array-contains') return Array.isArray(x) && x.includes(v);
        return x === v;
      }))
      .map(([id, d]) => ({ id, ref: refDe(n, id), data: () => d }));
    return { empty: docs.length === 0, size: docs.length, docs, forEach: (fn) => docs.forEach(fn) };
  },
});
const refDe = (n, id) => ({
  id,
  get: async () => ({ id, exists: !!(datos[n] || {})[id], data: () => (datos[n] || {})[id] }),
  update: async (c) => { datos[n][id] = { ...datos[n][id], ...c }; },
  set: async (c) => {
    if (n === 'SolicitudesTraza' && fallarTraza) throw new Error('sin permiso');
    (datos[n] = datos[n] || {})[id] = c;
  },
});
let sec = 0;
const db = {
  collection: (n) => ({ ...consulta(n), doc: (id) => refDe(n, id), add: async (d) => { sec += 1; const id = `sol${sec}`; (datos[n] = datos[n] || {})[id] = d; return refDe(n, id); } }),
  runTransaction: async (fn) => fn({ get: (r) => r.get(), set: (r, u) => r.set(u), update: (r, u) => r.update(u) }),
};
const admin = {
  firestore: Object.assign(() => ({}), { Timestamp: { now: () => ({ toMillis: () => 1 }) }, FieldPath: { documentId: () => ID }, FieldValue: { increment: (x) => x } }),
  messaging: () => ({
    send: async (m) => {
      pushes.push(m);
      if (m.token === 'TOK-MALO') { const e = new Error('no registrado'); e.code = 'messaging/registration-token-not-registered'; throw e; }
      return 'ok';
    },
  }),
  auth: () => ({}),
};
const bucket = { name: 'prueba', getFiles: async () => [[]], file: () => ({ save: async () => {}, delete: async () => {} }) };
require.cache[path.resolve(__dirname, '../src/firebase.js')] = { exports: { admin, db, bucket }, loaded: true, id: 'f' };
require.cache[require.resolve('firebase/auth')] = { exports: { getAuth: () => ({}), signInWithEmailAndPassword: async () => ({}) }, loaded: true, id: 'fa' };

// usuarios.services usa firebase-admin directamente para enviar los avisos.
const real = require('firebase-admin');
Object.defineProperty(real, 'messaging', { value: admin.messaging, configurable: true });
const U = require('../src/services/usuarios.services');
const { armarTraza } = require('../src/services/trazaSolicitud');

// Cada envío cierra las anteriores: aquí se prueba la traza, no el tope de
// solicitudes abiertas (probar-tope-solicitudes.js).
const llamar = (body) => new Promise((resolve) => {
  Object.values(datos.Solicitudes || {}).forEach((d) => { d.status = 'Cancelado'; });
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { resolve({ status: this.statusCode, data: d }); }, send(d) { resolve({ status: this.statusCode, data: d }); } };
  U.saveSolicitud({ body, sesion: null }, res);
});
const silencio = async (fn) => { const g = [console.log, console.warn, console.error]; console.log = console.warn = console.error = () => {}; try { return await fn(); } finally { [console.log, console.warn, console.error] = g; } };

let fallos = 0;
const ok = (c, m, x) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) { fallos += 1; console.log('   ', JSON.stringify(x)); } };
const BASE = { descripcion: 'Ruido al frenar', vehiculo: { id: 'v1' }, categoriaId: 'cat', uid_usuario: 'conductor', latitude: 10.5, longitude: -66.9 };

(async () => {
  console.log('Solicitud abierta');
  let r = await silencio(() => llamar(BASE));
  let t = datos.SolicitudesTraza[r.data.id];
  ok(r.status === 201 && !!t, 'se crea la solicitud y su traza', r);
  ok(t.tipo === 'abierta' && t.conductor_con_ubicacion === true && t.radio_km === 10, 'tipo, ubicación y radio', t);
  ok(t.negocios_en_categoria === 5 && t.negocios_en_radio === 3, '5 negocios vigentes en la categoría, 3 dentro del radio', t);
  ok(t.candidatos === 3 && t.con_notificaciones === 2 && t.sin_notificaciones === 1, '3 candidatos: 2 con notificaciones, 1 sin', t);
  ok(t.avisos_aceptados === 1 && t.avisos_rechazados === 1 && t.errores['messaging/registration-token-not-registered'] === 1, '1 aviso aceptado, 1 rechazado con su código', t);
  const por = Object.fromEntries(t.negocios.map((n) => [n.uid, n]));
  ok(por.cerca1.aviso === 'aceptado' && por.cerca2.aviso === 'sin_notificaciones' && por.cerca3.aviso === 'rechazado' && por.cerca3.codigo, 'el detalle dice qué pasó con cada negocio', t.negocios);
  ok(!/TOK-/.test(JSON.stringify(t)), 'la traza no guarda ningún token', t);
  ok(pushes.length === 2 && pushes[0].data.secretCode === 'NuevaSolicitud' && pushes[0].notification.title === '¡Nueva oportunidad!', 'el aviso es el mismo de siempre y solo va a quienes tienen token', pushes);
  ok(datos.Solicitudes[r.data.id].traza === undefined && !JSON.stringify(datos.Solicitudes[r.data.id]).includes('avisos_'), 'la solicitud no lleva la traza dentro', datos.Solicitudes[r.data.id]);
  ok(Array.isArray(r.data.talleres) && r.data.talleres.length === 3 && !/TOK-/.test(JSON.stringify(r.data)), 'la respuesta al conductor sigue igual y sin tokens', r.data);

  console.log('Sin ubicación del conductor');
  pushes.length = 0;
  r = await silencio(() => llamar({ ...BASE, latitude: '', longitude: '' }));
  t = datos.SolicitudesTraza[r.data.id];
  ok(r.status === 201 && t.conductor_con_ubicacion === false && t.negocios_en_categoria === 5 && t.candidatos === 0 && pushes.length === 0, 'queda anotado que no había ubicación y no salió ningún aviso', t);

  console.log('Categoría sin negocios');
  r = await silencio(() => llamar({ ...BASE, categoriaId: 'nadie' }));
  t = datos.SolicitudesTraza[r.data.id];
  ok(r.status === 201 && t.negocios_en_categoria === 0 && t.candidatos === 0 && t.avisos_aceptados === 0, 'cero candidatos queda registrado', t);

  console.log('Solicitud directa');
  pushes.length = 0;
  r = await silencio(() => llamar({ ...BASE, uid_taller: 'cerca2' }));
  t = datos.SolicitudesTraza[r.data.id];
  ok(t.tipo === 'directa' && t.candidatos === 1 && t.sin_notificaciones === 1 && t.negocios[0].aviso === 'sin_notificaciones' && pushes.length === 0, 'a un negocio sin notificaciones: queda anotado que no se enteró', t);
  r = await silencio(() => llamar({ ...BASE, uid_taller: 'cerca1' }));
  t = datos.SolicitudesTraza[r.data.id];
  ok(t.candidatos === 1 && t.avisos_aceptados === 1 && t.radio_km === null, 'a un negocio con notificaciones: aviso aceptado', t);

  console.log('Si la traza no se puede guardar');
  fallarTraza = true;
  r = await silencio(() => llamar(BASE));
  ok(r.status === 201 && !!datos.Solicitudes[r.data.id] && !datos.SolicitudesTraza[r.data.id], 'la solicitud se crea igual', r);
  fallarTraza = false;

  console.log('Función pura');
  const muchos = Array.from({ length: 30 }, (_, i) => ({ uid_taller: `t${i}`, nombre: 'x'.repeat(100), kmDistance: 1.23456, token: 'T' }));
  const a = armarTraza({ tipo: 'abierta', conUbicacion: true, radioKm: 10, enCategoria: 30, enRadio: 30, candidatos: muchos, resultados: [], fecha: 1 });
  ok(a.negocios.length === 20 && a.negocios[0].nombre.length === 60 && a.negocios[0].km === 1.23 && a.candidatos === 30, 'el detalle se limita a 20 negocios y recorta textos; los totales no', a);

  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
