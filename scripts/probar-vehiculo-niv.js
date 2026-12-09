// Serial N.I.V. del vehículo: la lectura con IA lo devuelve limpio y el
// guardado lo conserva. Una app anterior, que no lo manda, no lo borra.
// Base en memoria (no toca nada real).
//   node scripts/probar-vehiculo-niv.js
const path = require('path');

const MODO = (process.env.AUTH_MODE || 'enforce').toLowerCase();
process.env.AUTH_MODE = MODO;

const nuevaBase = () => ({
  Usuarios: { ana: { typeUser: 'Cliente' } },
});
let datos = nuevaBase();
const campo = (o, r) => r.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
const consulta = (n, f = []) => ({
  where: (c, op, v) => consulta(n, [...f, [c, op, v]]),
  limit: () => consulta(n, f),
  get: async () => {
    const docs = Object.entries(datos[n] || {})
      .filter(([, d]) => f.every(([c, op, v]) => (op === 'in' ? v.includes(campo(d, c)) : campo(d, c) === v)))
      .map(([id, d]) => ({ id, ref: refDe(n, id), data: () => d }));
    return { empty: docs.length === 0, size: docs.length, docs };
  },
});
const refDe = (n, id) => ({
  id,
  get: async () => ({ id, exists: !!(datos[n] || {})[id], data: () => (datos[n] || {})[id] }),
  update: async (c) => { datos[n][id] = { ...datos[n][id], ...c }; },
  set: async (c) => { (datos[n] = datos[n] || {})[id] = c; },
  delete: async () => { delete datos[n][id]; },
  collection: (sub) => db.collection(`${n}/${id}/${sub}`),
});
const db = {
  collection: (n) => ({ ...consulta(n), doc: (id) => refDe(n, id), add: async (d) => { const id = `n${Date.now()}`; (datos[n] = datos[n] || {})[id] = d; return refDe(n, id); } }),
  batch: () => { const ops = []; return { update: (ref, c) => ops.push([ref, c]), commit: async () => { for (const [r, c] of ops) await r.update(c); } }; },
};
const admin = {
  auth: () => ({ verifyIdToken: async (t) => { const uid = t.replace(/^a\.b\./, ''); return uid === 'jefe' ? { uid, email: 'jefe@solvers.test' } : { uid }; }, getUser: async (uid) => ({ uid }) }),
};
const bucket = { name: 'prueba', getFiles: async () => [[]], file: () => ({ save: async () => {}, delete: async () => {} }) };
require.cache[path.resolve(__dirname, '../src/firebase.js')] = { exports: { admin, db, bucket }, loaded: true, id: 'f' };
require.cache[require.resolve('firebase/auth')] = { exports: { getAuth: () => ({}), signInWithEmailAndPassword: async () => ({}) }, loaded: true, id: 'fa' };

const { autenticacion } = require('../src/middlewares/auth');
const U = require('../src/services/usuarios.services');

const resFalsa = (resolve) => ({
  statusCode: 200,
  status(c) { this.statusCode = c; return this; },
  json(d) { resolve({ status: this.statusCode, data: d }); },
  send(d) { resolve({ status: this.statusCode, data: d }); },
  set() { return this; },
});
const llamar = (ruta, handler, quien, body) => new Promise((resolve) => {
  const corte = ruta.lastIndexOf('/');
  const req = { method: 'POST', baseUrl: '/api' + ruta.slice(0, corte), path: ruta.slice(corte), headers: quien ? { authorization: `Bearer a.b.${quien}` } : {}, body };
  autenticacion(req, resFalsa(resolve), () => handler(req, resFalsa(resolve)));
});
const silenciar = (fn) => async (...a) => { const w = console.warn; const e = console.error; const l = console.log; console.warn = () => {}; console.error = () => {}; console.log = () => {}; try { return await fn(...a); } finally { console.warn = w; console.error = e; console.log = l; } };
const L = silenciar(llamar);
// Handler que solo dice "llegó": para probar la regla de la ruta sin el servicio.
const llega = (req, res) => res.json({ llego: true });

let fallos = 0;
const ok = (c, m, x) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) { fallos += 1; console.log('   ', JSON.stringify(x)); } };
const ENF = MODO === 'enforce';
const NEGADO = ENF ? 403 : 200;

(async () => {
  const { limpiarSerial, normalizar, ESQUEMA } = require('../src/services/documentoVehiculo');
  console.log('Limpieza del serial');
  ok(limpiarSerial(' 8z1-tj5c68 dv300123 ') === '8Z1TJ5C68DV300123', 'quita espacios y guiones y pasa a mayúsculas', limpiarSerial(' 8z1-tj5c68 dv300123 '));
  ok(limpiarSerial('AB1') === null && limpiarSerial('') === null, 'menos de 5 caracteres no es un serial');
  ok(limpiarSerial(null) === null && limpiarSerial(123456) === null && limpiarSerial({ a: 1 }) === null, 'lo que no es texto se descarta');
  ok(limpiarSerial('X'.repeat(25)) === 'X'.repeat(25) && limpiarSerial('X'.repeat(26)) === null, 'hasta 25 vale; más largo se descarta, no se recorta');
  ok(normalizar({ placa: 'AB123CD', serial_niv: 'X'.repeat(30) }).serial_niv === null, 'una lectura demasiado larga queda en null');
  ok(ESQUEMA.required.includes('serial_niv') && !!ESQUEMA.properties.serial_niv, 'la IA debe devolver el campo');
  const n = normalizar({ documento: 'certificado_circulacion', placa: 'ab123cd', marca: 'Toyota', modelo: 'Corolla', anio: 2015, color: 'Gris', tipo: 'Automóvil', serial_niv: '8xa-53zec9 f9512345' });
  ok(n.serial_niv === '8XA53ZEC9F9512345' && n.placa === 'AB123CD', 'la lectura normalizada trae el serial limpio', n);
  ok(normalizar({ placa: 'AB123CD', serial_niv: null }).serial_niv === null, 'sin serial en el documento: null');

  console.log('Guardado del vehículo');
  const veh = () => Object.entries(datos['Usuarios/ana/Vehiculos'] || {});
  let r = await L('/usuarios/saveOrUpdateVehiculo', U.saveOrUpdateVehiculo, 'ana', { uiduser: 'ana', vehiculo_placa: 'AB123CD', vehiculo_marca: 'Toyota', vehiculo_niv: '8xa 53zec9-f9512345', KM: '1000' });
  ok(r.status === 201 && veh().length === 1 && veh()[0][1].vehiculo_niv === '8XA53ZEC9F9512345', 'al crear se guarda limpio', { r, v: veh() });
  const id = veh()[0][0];
  r = await L('/usuarios/saveOrUpdateVehiculo', U.saveOrUpdateVehiculo, 'ana', { uiduser: 'ana', uidvehicle: id, vehiculo_placa: 'AB123CD', vehiculo_marca: 'Toyota', KM: '2000' });
  ok(r.status < 300 && veh()[0][1].vehiculo_niv === '8XA53ZEC9F9512345' && veh()[0][1].KM === '2000', 'una app anterior edita sin mandarlo: el serial se conserva', { r, v: veh() });
  r = await L('/usuarios/saveOrUpdateVehiculo', U.saveOrUpdateVehiculo, 'ana', { uiduser: 'ana', uidvehicle: id, vehiculo_placa: 'AB123CD', vehiculo_niv: 'WVWZZZ1JZXW000001' });
  ok(r.status < 300 && veh()[0][1].vehiculo_niv === 'WVWZZZ1JZXW000001', 'se puede corregir', veh());
  for (const malo of ['AB1', 'X'.repeat(26), '---']) {
    r = await L('/usuarios/saveOrUpdateVehiculo', U.saveOrUpdateVehiculo, 'ana', { uiduser: 'ana', uidvehicle: id, vehiculo_placa: 'OTRA', vehiculo_niv: malo });
    ok(r.status === 400 && veh()[0][1].vehiculo_niv === 'WVWZZZ1JZXW000001' && veh()[0][1].vehiculo_placa === 'AB123CD', `serial inválido («${malo.slice(0, 6)}…»): 400 y no cambia nada`, { r, v: veh() });
  }
  r = await L('/usuarios/saveOrUpdateVehiculo', U.saveOrUpdateVehiculo, 'ana', { uiduser: 'ana', vehiculo_placa: 'NUEVO', vehiculo_niv: 'AB1' });
  ok(r.status === 400 && veh().length === 1, 'crear con serial inválido: 400 y no se crea', veh());
  r = await L('/usuarios/saveOrUpdateVehiculo', U.saveOrUpdateVehiculo, 'ana', { uiduser: 'ana', uidvehicle: id, vehiculo_placa: 'AB123CD', vehiculo_niv: '' });
  ok(r.status < 300 && veh()[0][1].vehiculo_niv === '', 'y borrar dejándolo vacío', veh());
  r = await L('/usuarios/saveOrUpdateVehiculo', U.saveOrUpdateVehiculo, 'ana', { uiduser: 'ana', uidvehicle: id, vehiculo_placa: 'AB123CD', vehiculo_niv: { $ne: 1 } });
  ok(r.status < 300 && veh()[0][1].vehiculo_niv === '', 'un valor que no es texto se ignora', veh());
  datos = nuevaBase();
  r = await L('/usuarios/saveOrUpdateVehiculo', U.saveOrUpdateVehiculo, 'ana', { uiduser: 'ana', vehiculo_placa: 'ZZ999ZZ' });
  ok(r.status === 201 && !('vehiculo_niv' in veh()[0][1]), 'crear sin serial (app anterior): no se inventa el campo', veh());

  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
