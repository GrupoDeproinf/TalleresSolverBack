// El certificador solo escribe sobre los negocios de su alcance: los que
// esperan revisión en su zona, y el que él mismo aprobó (para cargarle
// servicios). El resto de la cartera y las cuentas de conductores no son
// suyas. Base en memoria (no toca nada real).
//   node scripts/probar-certificador-alcance.js            (modo enforce)
//   AUTH_MODE=report node scripts/probar-certificador-alcance.js
const path = require('path');

const MODO = (process.env.AUTH_MODE || 'enforce').toLowerCase();
process.env.AUTH_MODE = MODO;

const plan = { subscripcion_actual: { cantidad_servicios: '3' } };
const nuevaBase = () => ({
  Admins: { a1: { email: 'jefe@solvers.test' } },
  Usuarios: {
    ana: { typeUser: 'Cliente' },
    pend: { typeUser: 'Taller', status: 'En espera por aprobación', estado: 'Miranda', ...plan },
    docs: { typeUser: 'Taller', status: 'En espera de documentos', estado: 'Aragua', ...plan },
    mio: { typeUser: 'Taller', status: 'Aprobado', estado: 'Miranda', certificador_key: 'cert', ...plan },
    ajeno: { typeUser: 'Taller', status: 'Aprobado', estado: 'Miranda', certificador_key: 'otro', ...plan },
    rech: { typeUser: 'Taller', status: 'Rechazado', estado: 'Miranda', certificador_key: 'cert', ...plan },
    lejos: { typeUser: 'Taller', status: 'En espera por aprobación', estado: 'Zulia', ...plan },
    cert: { typeUser: 'Certificador', nombre: 'Carla', estado: ['Miranda', 'Aragua'] },
    certsin: { typeUser: 'Certificador', nombre: 'Sin zona' },
  },
  Servicios: {
    sPend: { uid_taller: 'pend', nombre_servicio: 'Frenos', estatus: false },
    sAjeno: { uid_taller: 'ajeno', nombre_servicio: 'Aceite', estatus: true },
  },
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
  console.log(`Modo ${MODO}`);
  let r;
  const nuevo = (uid_taller, extra = {}) => ({ uid_taller, nombre_servicio: 'Alineación', estatus: false, precio: 10, ...extra });
  const cuantos = (t) => Object.values(datos.Servicios).filter((s) => s.uid_taller === t).length;

  console.log('Crear un servicio (se bloquea siempre, también en report)');
  for (const [t, que] of [['pend', 'pendiente de su zona'], ['docs', 'en espera de documentos, su segunda zona'], ['mio', 'aprobado por él mismo']]) {
    datos = nuevaBase();
    const antes = cuantos(t);
    r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'cert', nuevo(t));
    ok(r.status < 300 && cuantos(t) === antes + 1, `negocio ${que}: lo crea`, r);
  }
  for (const [t, que] of [['ajeno', 'aprobado por otra persona'], ['rech', 'rechazado'], ['lejos', 'pendiente de otra zona'], ['ana', 'una cuenta de conductor'], ['noexiste', 'una cuenta que no existe']]) {
    datos = nuevaBase();
    const antes = Object.keys(datos.Servicios).length;
    r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'cert', nuevo(t));
    ok(r.status === 403 && Object.keys(datos.Servicios).length === antes, `${que}: 403 y no se crea nada`, r);
  }
  datos = nuevaBase();
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'certsin', nuevo('pend'));
  ok(r.status === 403 && cuantos('pend') === 1, 'certificador sin zona: 403', r);
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'cert', nuevo(['pend']));
  ok(r.status === 403, 'uid_taller que no es texto: 403', r);
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'cert', { nombre_servicio: 'X' });
  ok(r.status === 403, 'sin uid_taller: 403', r);
  datos = nuevaBase();
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'jefe', nuevo('ajeno'));
  ok(r.status < 300 && cuantos('ajeno') === 2, 'el administrador sí crea en cualquier negocio', r);

  console.log('Editar y borrar servicios');
  datos = nuevaBase();
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'cert', nuevo('pend', { id: 'sPend', nombre_servicio: 'Frenos ABS' }));
  ok(r.status < 300 && datos.Servicios.sPend.nombre_servicio === 'Frenos ABS', 'edita un servicio del negocio pendiente', r);
  datos = nuevaBase();
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'cert', nuevo('pend', { id: 'sAjeno', nombre_servicio: 'Cambiado' }));
  ok(r.status === 403 && datos.Servicios.sAjeno.nombre_servicio === 'Aceite' && datos.Servicios.sAjeno.uid_taller === 'ajeno', 'no edita el servicio de otro negocio dando un negocio suyo: 403', r);
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'cert', nuevo('ajeno', { id: 'sAjeno', nombre_servicio: 'Cambiado' }));
  ok(r.status === 403 && datos.Servicios.sAjeno.nombre_servicio === 'Aceite', 'ni dando el negocio real: 403', r);
  r = await L('/usuarios/deleteService', U.deleteService, 'cert', { id: 'sAjeno', uid_taller: 'pend' });
  ok(r.status === 403 && !!datos.Servicios.sAjeno, 'no borra el servicio de otro negocio dando un negocio suyo: 403', r);
  r = await L('/usuarios/deleteService', U.deleteService, 'cert', { id: 'sAjeno', uid_taller: 'ajeno' });
  ok(r.status === 403 && !!datos.Servicios.sAjeno, 'ni dando el negocio real: 403', r);
  r = await L('/usuarios/deleteService', U.deleteService, 'cert', { id: 'sPend', uid_taller: 'pend' });
  ok(r.status === 200 && !datos.Servicios.sPend, 'borra un servicio del negocio pendiente', r);
  datos = nuevaBase();
  r = await L('/usuarios/deleteService', U.deleteService, 'jefe', { id: 'sAjeno', uid_taller: 'ajeno' });
  ok(r.status === 200 && !datos.Servicios.sAjeno, 'el administrador sí borra el de cualquiera', r);

  datos = nuevaBase();
  datos.Servicios.sMio = { uid_taller: 'mio', nombre_servicio: 'Caja', estatus: true };
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'cert', nuevo('mio', { id: 'sMio', nombre_servicio: 'Caja automática' }));
  ok(r.status < 300 && datos.Servicios.sMio.nombre_servicio === 'Caja automática', 'edita un servicio del negocio que él aprobó', r);
  r = await L('/usuarios/deleteService', U.deleteService, 'cert', { id: 'sMio', uid_taller: 'mio' });
  ok(r.status === 403 && !!datos.Servicios.sMio, 'pero no lo borra: 403', r);

  console.log('El negocio que él aprobó: solo servicios');
  for (const ruta of ['UpdateTallerUsuarioDocs', 'UpdateTaller', 'actualizarPerfilTaller', 'SaveTallerAll', 'UpdateUsuariosAll', 'updateScheduleDate', 'deleteUserFromAuth', 'ReportarPagoData', 'deleteService']) {
    r = await L(`/usuarios/${ruta}`, llega, 'cert', ruta === 'deleteService' ? { uid_taller: 'mio' } : { uid: 'mio' });
    ok(r.status === 403, `${ruta} sobre el aprobado por él: 403`, r);
  }

  console.log('Con las funciones reales: el destino es el que se validó');
  datos = nuevaBase();
  r = await L('/usuarios/updateScheduleDate', U.updateScheduleDate, 'cert', { uid: 'pend', scheduled_visit: '16-12-2026' });
  ok(r.status === 200 && datos.Usuarios.pend.scheduled_visit === '16-12-2026', 'agenda la visita de un pendiente de su zona', r);
  for (const t of ['ajeno', 'mio', 'lejos', 'ana']) {
    r = await L('/usuarios/updateScheduleDate', U.updateScheduleDate, 'cert', { uid: t, scheduled_visit: '16-12-2026' });
    ok(r.status === 403 && datos.Usuarios[t].scheduled_visit === undefined, `no agenda sobre «${t}»: 403 y sin cambios`, r);
  }
  for (const t of ['ajeno', 'mio', 'ana']) {
    r = await L('/usuarios/deleteUserFromAuth', U.deleteUserFromAuth, 'cert', { uid: t });
    ok(r.status === 403 && !!datos.Usuarios[t], `no borra la cuenta «${t}»: 403 y sigue ahí`, r);
  }

  console.log('Otras escrituras sobre una cuenta (rutas siempre cerradas)');
  for (const ruta of ['UpdateTallerUsuarioDocs', 'UpdateTaller', 'actualizarPerfilTaller', 'SaveTallerAll', 'UpdateUsuariosAll', 'updateScheduleDate', 'deleteUserFromAuth', 'ReportarPagoData', 'UpdateClient']) {
    r = await L(`/usuarios/${ruta}`, llega, 'cert', { uid: 'pend' });
    const a = r.status === 200 && r.data.llego;
    r = await L(`/usuarios/${ruta}`, llega, 'cert', { uid: 'ajeno' });
    const b = r.status === 403;
    r = await L(`/usuarios/${ruta}`, llega, 'cert', { uid: 'ana' });
    const c = r.status === 403;
    r = await L(`/usuarios/${ruta}`, llega, 'cert', { uid: 'cert' });
    const d = r.status === 200;
    r = await L(`/usuarios/${ruta}`, llega, 'jefe', { uid: 'ajeno' });
    ok(a && b && c && d && r.status === 200, `${ruta}: pendiente de su zona sí; aprobado ajeno y conductor 403; su propia cuenta sí; el administrador, todo`, { a, b, c, d, admin: r.status });
  }
  for (const ruta of ['saveOrUpdateVehiculo', 'deleteVehiculo']) {
    r = await L(`/usuarios/${ruta}`, llega, 'cert', { uiduser: 'ana' });
    ok(r.status === 403, `${ruta} sobre un conductor: 403`, r);
  }

  console.log('Lecturas: siguen el modo general');
  r = await L('/usuarios/getVehiculosByUsuarioUid', llega, 'cert', { uid: 'ana' });
  ok(r.status === NEGADO, `vehículos de un conductor: ${NEGADO}`, r);
  r = await L('/home/getSubscriptionById', llega, 'cert', { uid: 'ajeno' });
  ok(r.status === NEGADO, `pagos de un negocio aprobado por otro: ${NEGADO}`, r);
  r = await L('/home/getSubscriptionById', llega, 'cert', { uid: 'pend' });
  ok(r.status === 200 && r.data.llego, 'pagos de un pendiente de su zona: pasa', r);

  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
