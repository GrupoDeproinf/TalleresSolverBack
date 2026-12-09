// Aprobar o rechazar un negocio (actualizarStatusUsuario) solo lo hace el
// personal con sesión verificable, también en modo report. Un intento sin
// permiso no cambia nada: ni el estatus, ni el plan, ni los servicios.
// Express de verdad y base en memoria: no toca nada real.
//   node scripts/probar-aprobar-taller.js            (modo report)
//   AUTH_MODE=enforce node scripts/probar-aprobar-taller.js
const path = require('path');
const http = require('http');

const MODO = (process.env.AUTH_MODE || 'report').toLowerCase();
process.env.AUTH_MODE = MODO;

const nuevaBase = () => ({
  Usuarios: {
    nuevo: {
      typeUser: 'Taller', status: 'En espera por aprobación', nombre: 'Nuevo', estado: 'Miranda',
      subscripcion_actual: { uid: 'sub1', nombre: 'GRATIS', monto: 0, vigencia: '5', status: 'Aprobado', cantidad_servicios: '5', fecha_inicio: null, fecha_fin: null, pendiente_inicio: true },
    },
    otro: { typeUser: 'Taller', status: 'Aprobado', nombre: 'Otro taller', estado: 'Miranda' },
    rech: { typeUser: 'Taller', status: 'Rechazado', nombre: 'Rechazado', estado: 'Miranda' },
    lejos: { typeUser: 'Taller', status: 'En espera por aprobación', nombre: 'De otra zona', estado: 'Zulia' },
    docs: { typeUser: 'Taller', status: 'En espera de documentos', nombre: 'Sin fotos', estado: 'Aragua' },
    sinzona: { typeUser: 'Taller', status: 'En espera por aprobación', nombre: 'Sin estado' },
    cert: { typeUser: 'Certificador', nombre: 'Carla Certificadora', estado: ['Miranda', 'Aragua'] },
    certsin: { typeUser: 'Certificador', nombre: 'Sin zona' },
    certanon: { typeUser: 'Certificador', estado: 'Miranda' },
    certuno: { typeUser: 'Certificador', nombre: 'Una zona', estado: 'Zulia' },
    ana: { typeUser: 'Cliente' },
  },
  Admins: { a1: { nombre: 'Admin', email: 'jefe@solvers.test' } },
  Subscripciones: { sub1: { taller_uid: 'nuevo', nombre: 'GRATIS', monto: 0, vigencia: '5', fecha_inicio: null, fecha_fin: null, pendiente_inicio: true } },
  Servicios: { s1: { uid_taller: 'nuevo', nombre_servicio: 'Frenos', estatus: false } },
});
let datos = nuevaBase();
const campo = (o, r) => r.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
const poner = (o, r, v) => { const k = r.split('.'); let x = o; while (k.length > 1) { const c = k.shift(); x[c] = x[c] && typeof x[c] === 'object' ? { ...x[c] } : {}; x = x[c]; } x[k[0]] = v; };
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
  update: async (c) => { const d = { ...datos[n][id] }; Object.entries(c).forEach(([k, v]) => poner(d, k, v)); datos[n][id] = d; },
  set: async (c) => { (datos[n] = datos[n] || {})[id] = c; },
});
const db = {
  collection: (n) => ({ ...consulta(n), doc: (id) => refDe(n, id) }),
  batch: () => { const ops = []; return { update: (ref, c) => ops.push([ref, c]), commit: async () => { for (const [r, c] of ops) await r.update(c); } }; },
  runTransaction: async (fn) => fn({ get: (r) => r.get(), update: (r, c) => r.update(c), set: (r, c) => r.set(c) }),
};
const admin = {
  auth: () => ({
    verifyIdToken: async (t) => { if (!t.startsWith('a.b.')) throw new Error('token inválido'); const uid = t.replace(/^a\.b\./, ''); return { uid, ...(uid === 'jefe' ? { email: 'jefe@solvers.test' } : {}) }; },
    getUser: async (uid) => ({ uid }),
  }),
};
const bucket = { name: 'prueba', getFiles: async () => [[]], file: () => ({ save: async () => {}, delete: async () => {} }) };
require.cache[path.resolve(__dirname, '../src/firebase.js')] = { exports: { admin, db, bucket }, loaded: true, id: 'f' };
require.cache[require.resolve('firebase/auth')] = { exports: { getAuth: () => ({}), signInWithEmailAndPassword: async () => ({}) }, loaded: true, id: 'fa' };

const express = require('express');
const { autenticacion } = require('../src/middlewares/auth');
const U = require('../src/services/usuarios.services');

const app = express();
app.use(express.json());
// Montado igual que en src/app.js: el control va sobre /api, antes de las rutas.
app.use('/api', autenticacion);
const r = express.Router();
r.post('/actualizarStatusUsuario', U.actualizarStatusUsuario);
r.post('/getTalleres', U.getTalleres);
app.use('/api/usuarios', r);

let fallos = 0;
const ok = (c, m, x) => { process.stdout.write(`${c ? '✔' : '✘'} ${m}\n`); if (!c) { fallos += 1; process.stdout.write(`    ${JSON.stringify(x)}\n`); } };
const intacto = () => {
  const u = datos.Usuarios.nuevo;
  return u.status === 'En espera por aprobación' && u.certificador_key === undefined && u.motivoRechazo === undefined
    && u.subscripcion_actual.pendiente_inicio === true && !u.subscripcion_actual.fecha_inicio && !u.subscripcion_actual.fecha_fin
    && datos.Subscripciones.sub1.pendiente_inicio === true && !datos.Subscripciones.sub1.fecha_inicio
    && datos.Servicios.s1.estatus === false;
};

(async () => {
  const g = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = () => {};
  const srv = http.createServer(app);
  await new Promise((listo) => srv.listen(0, '127.0.0.1', listo));
  const base = `http://127.0.0.1:${srv.address().port}/api/usuarios`;
  const llamar = async (ruta, quien, body) => {
    const res = await fetch(base + ruta, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(quien ? { Authorization: quien.includes('.') || quien.includes(' ') ? quien : `Bearer a.b.${quien}` } : {}) }, body: JSON.stringify(body || {}) });
    const t = await res.text();
    let d; try { d = JSON.parse(t); } catch (e) { d = t; }
    return { status: res.status, data: d };
  };
  const APROBAR = { uid: 'nuevo', nuevoStatus: 'Aprobado', certificador_nombre: 'X', certificador_key: 'cert' };
  const RECHAZAR = { uid: 'nuevo', nuevoStatus: 'Rechazado', certificador_nombre: 'X', certificador_key: 'cert', motivoRechazo: 'Falta el RIF' };
  process.stdout.write(`Modo ${MODO}\n`);

  process.stdout.write('Sin permiso: se bloquea siempre y no cambia nada\n');
  for (const [nombre, quien, esperado] of [
    ['sin sesión', null, 401],
    ['sesión inválida', 'Bearer no.es.valido', 401],
    ['panel antiguo (Bearer <uid>)', 'Bearer cert', 401],
    ['conductor', 'ana', 403],
    ['el propio taller', 'nuevo', 403],
    ['otro taller', 'otro', 403],
  ]) {
    for (const [accion, cuerpo] of [['aprobar', APROBAR], ['rechazar', RECHAZAR]]) {
      datos = nuevaBase();
      const x = await llamar('/actualizarStatusUsuario', quien, cuerpo);
      ok(x.status === esperado && intacto(), `${nombre} intenta ${accion}: ${esperado} y nada cambia`, { x, u: datos.Usuarios.nuevo });
    }
  }
  for (const variante of ['/ACTUALIZARSTATUSUSUARIO', '/actualizarstatususuario/', '/ActualizarStatusUsuario']) {
    datos = nuevaBase();
    const x = await llamar(variante, null, APROBAR);
    ok((x.status === 401 || x.status === 404) && intacto(), `variante ${variante} sin sesión: ${x.status} y nada cambia`, { x, u: datos.Usuarios.nuevo });
  }

  process.stdout.write('Personal con sesión: funciona como antes\n');
  datos = nuevaBase();
  let x = await llamar('/actualizarStatusUsuario', 'cert', APROBAR);
  let u = datos.Usuarios.nuevo;
  ok(x.status === 200 && x.data.message === 'El estado del usuario ha sido actualizado exitosamente', 'el certificador aprueba: 200 y el mismo mensaje que espera la app', x);
  ok(u.status === 'Aprobado' && u.certificador_key === 'cert', 'el negocio queda Aprobado con su certificador', u);
  ok(u.certificador_nombre === 'Carla Certificadora', 'y con el nombre real del certificador, no el que venga en el envío', u.certificador_nombre);
  ok(u.subscripcion_actual.pendiente_inicio === false && !!u.subscripcion_actual.fecha_inicio && !!u.subscripcion_actual.fecha_fin, 'arranca su plan', u.subscripcion_actual);
  const dias = Math.round((u.subscripcion_actual.fecha_fin.toMillis() - u.subscripcion_actual.fecha_inicio.toMillis()) / 86400000);
  ok(dias === 5, 'con los 5 días del plan GRATIS', dias);
  ok(datos.Servicios.s1.estatus === true, 'y se publican sus servicios', datos.Servicios.s1);

  datos = nuevaBase();
  x = await llamar('/actualizarStatusUsuario', 'cert', RECHAZAR);
  u = datos.Usuarios.nuevo;
  ok(x.status === 200 && u.status === 'Rechazado' && u.motivoRechazo === 'Falta el RIF', 'el certificador rechaza: queda Rechazado con su motivo', { x, u });
  ok(u.subscripcion_actual.pendiente_inicio === true && datos.Servicios.s1.estatus === false, 'al rechazar no arranca el plan ni se publican servicios', u);

  datos = nuevaBase();
  x = await llamar('/actualizarStatusUsuario', 'jefe', APROBAR);
  ok(x.status === 200 && datos.Usuarios.nuevo.status === 'Aprobado', 'un administrador también puede aprobar', x);

  datos = nuevaBase();
  x = await llamar('/actualizarStatusUsuario', 'cert', { uid: 'nuevo' });
  ok(x.status === 400 && intacto(), 'con sesión pero sin el estatus: 400 y nada cambia', x);

  process.stdout.write('El certificador solo decide sobre pendientes de su zona\n');
  const sinCambio = (id, st) => datos.Usuarios[id].status === st && datos.Usuarios[id].certificador_key === undefined;
  for (const [id, st, que] of [
    ['otro', 'Aprobado', 'un negocio ya aprobado'],
    ['rech', 'Rechazado', 'un negocio ya rechazado'],
    ['lejos', 'En espera por aprobación', 'un pendiente de otra zona'],
    ['sinzona', 'En espera por aprobación', 'un pendiente sin estado'],
    ['ana', undefined, 'una cuenta que no es negocio'],
    ['noexiste', undefined, 'una cuenta que no existe'],
  ]) {
    for (const nuevoStatus of ['Aprobado', 'Rechazado']) {
      datos = nuevaBase();
      x = await llamar('/actualizarStatusUsuario', 'cert', { uid: id, nuevoStatus, motivoRechazo: 'x' });
      const igual = id === 'noexiste' ? datos.Usuarios.noexiste === undefined : (st === undefined ? datos.Usuarios[id].status === undefined : sinCambio(id, st));
      ok(x.status === 403 && x.data.codigo === 'SIN_PERMISO' && igual, `${que} → ${nuevoStatus}: 403 y nada cambia`, { x, u: datos.Usuarios[id] });
    }
  }
  datos = nuevaBase();
  x = await llamar('/actualizarStatusUsuario', 'cert', { uid: 'docs', nuevoStatus: 'Rechazado', motivoRechazo: 'x' });
  ok(x.status === 200 && datos.Usuarios.docs.status === 'Rechazado', 'sí decide sobre uno «En espera de documentos» de su segunda zona', x);
  datos = nuevaBase();
  x = await llamar('/actualizarStatusUsuario', 'certuno', { uid: 'lejos', nuevoStatus: 'Aprobado' });
  ok(x.status === 200 && datos.Usuarios.lejos.status === 'Aprobado' && datos.Usuarios.lejos.certificador_key === 'certuno', 'un certificador con una sola zona (texto) aprueba en la suya', x);
  datos = nuevaBase();
  x = await llamar('/actualizarStatusUsuario', 'certsin', APROBAR);
  ok(x.status === 403 && intacto(), 'un certificador sin zona asignada no decide sobre nadie', x);
  for (const raro of ['Pendiente', 'Eliminado', 'En espera por aprobación', 'cualquier cosa']) {
    datos = nuevaBase();
    x = await llamar('/actualizarStatusUsuario', 'cert', { uid: 'nuevo', nuevoStatus: raro });
    ok(x.status === 400 && intacto(), `el certificador no puede poner el estatus «${raro}»: 400`, x);
  }
  datos = nuevaBase();
  x = await llamar('/actualizarStatusUsuario', 'cert', { uid: { a: 1 }, nuevoStatus: 'Aprobado' });
  ok(x.status === 400 && intacto(), 'un uid que no es texto: 400', x);
  datos = nuevaBase();
  x = await llamar('/actualizarStatusUsuario', 'cert', APROBAR);
  const y = await llamar('/actualizarStatusUsuario', 'cert', RECHAZAR);
  ok(x.status === 200 && y.status === 403 && datos.Usuarios.nuevo.status === 'Aprobado', 'una vez aprobado, el mismo certificador ya no puede rechazarlo', { x, y });
  datos = nuevaBase();
  const [p1, p2] = await Promise.all([llamar('/actualizarStatusUsuario', 'cert', APROBAR), llamar('/actualizarStatusUsuario', 'cert', RECHAZAR)]);
  ok([p1.status, p2.status].sort().join() === '200,403', 'dos decisiones a la vez sobre el mismo negocio: solo vale una', [p1.status, p2.status]);
  datos = nuevaBase();
  x = await llamar('/actualizarStatusUsuario', 'jefe', { uid: 'otro', nuevoStatus: 'Rechazado', motivoRechazo: 'x' });
  ok(x.status === 200 && datos.Usuarios.otro.status === 'Rechazado', 'el administrador sí puede cambiar uno ya aprobado (como antes)', x);

  datos = nuevaBase();
  x = await llamar('/actualizarStatusUsuario', 'certanon', { ...APROBAR, certificador_nombre: 'Me invento un nombre' });
  ok(x.status === 200 && datos.Usuarios.nuevo.certificador_key === 'certanon' && datos.Usuarios.nuevo.certificador_nombre === '', 'certificador sin nombre en su ficha: no se guarda el nombre que mande', datos.Usuarios.nuevo.certificador_nombre);

  process.stdout.write('Si la puesta en marcha falla tras aprobar, se puede reintentar\n');
  datos = nuevaBase();
  // Aprobado por «cert», pero el plan no arrancó ni se publicaron servicios.
  Object.assign(datos.Usuarios.nuevo, { status: 'Aprobado', certificador_key: 'cert', certificador_nombre: 'Carla Certificadora' });
  x = await llamar('/actualizarStatusUsuario', 'cert', APROBAR);
  u = datos.Usuarios.nuevo;
  ok(x.status === 200 && u.subscripcion_actual.pendiente_inicio === false && !!u.subscripcion_actual.fecha_fin && datos.Servicios.s1.estatus === true, 'el mismo certificador reintenta: arranca el plan y se publican los servicios', { x, u });
  const fin = u.subscripcion_actual.fecha_fin.toMillis();
  x = await llamar('/actualizarStatusUsuario', 'cert', APROBAR);
  ok(x.status === 403 && datos.Usuarios.nuevo.subscripcion_actual.fecha_fin.toMillis() === fin, 'ya en marcha: otro intento es 403 y el plan no se reinicia', x);
  datos = nuevaBase();
  Object.assign(datos.Usuarios.nuevo, { status: 'Aprobado', certificador_key: 'cert' });
  x = await llamar('/actualizarStatusUsuario', 'cert', RECHAZAR);
  ok(x.status === 403 && datos.Usuarios.nuevo.status === 'Aprobado', 'el reintento no sirve para rechazar uno ya aprobado', x);
  datos = nuevaBase();
  Object.assign(datos.Usuarios.nuevo, { status: 'Aprobado', certificador_key: 'otro-cert' });
  x = await llamar('/actualizarStatusUsuario', 'cert', APROBAR);
  ok(x.status === 403 && datos.Usuarios.nuevo.subscripcion_actual.pendiente_inicio === true && datos.Usuarios.nuevo.certificador_key === 'otro-cert', 'ni para tocar uno que aprobó otra persona', x);

  process.stdout.write('La lista del certificador: solo pendientes de su zona\n');
  const ids = (r) => (Array.isArray(r.data) ? r.data.map((t) => t.nombre).sort().join('|') : JSON.stringify(r.data));
  datos = nuevaBase();
  for (const [nombre, cuerpo] of [
    ['como la app 1.4.14 (su zona y todos:true)', { estado: ['Miranda', 'Aragua'], todos: true }],
    ['pidiendo todos sin zona', { todos: true }],
    ['sin nada', {}],
    ['pidiendo otra zona', { estado: 'Zulia', todos: true }],
    ['pidiendo zonas de más', { estado: ['Miranda', 'Aragua', 'Zulia'], todos: true }],
  ]) {
    x = await llamar('/getTalleres', 'cert', cuerpo);
    const esperado = nombre === 'pidiendo otra zona' ? '' : 'Nuevo|Sin fotos';
    ok(x.status === 200 && ids(x) === esperado, `${nombre}: recibe «${esperado || 'nada'}»`, { s: x.status, d: ids(x) });
  }
  x = await llamar('/getTalleres', 'cert', { estado: 'Miranda', todos: true });
  ok(x.status === 200 && ids(x) === 'Nuevo', 'puede acotar a una de sus zonas', ids(x));
  x = await llamar('/getTalleres', 'certsin', { todos: true });
  ok(x.status === 200 && Array.isArray(x.data) && x.data.length === 0, 'certificador sin zona: lista vacía', x);
  x = await llamar('/getTalleres', 'certuno', {});
  ok(x.status === 200 && ids(x) === 'De otra zona', 'certificador con una sola zona: solo los suyos', ids(x));
  datos = nuevaBase(); ['nuevo', 'docs'].forEach((k) => { datos.Usuarios[k].status = 'Aprobado'; });
  x = await llamar('/getTalleres', 'cert', {});
  ok(x.status === 200 && Array.isArray(x.data) && x.data.length === 0, 'sin pendientes en su zona: lista vacía, no un error', x);
  datos = nuevaBase();
  x = await llamar('/getTalleres', 'jefe', { todos: true });
  ok(x.status === 200 && x.data.length === 6, 'el administrador sigue viendo toda la cartera con todos:true', x.data && x.data.length);
  x = await llamar('/getTalleres', 'jefe', {});
  ok(x.status === 200 && x.data.length === 4, 'y solo los pendientes de todo el país sin todos', x.data && x.data.length);
  for (const quien of [null, 'ana', 'nuevo']) {
    x = await llamar('/getTalleres', quien, { todos: true });
    ok(x.status === (quien ? 403 : 401), `${quien || 'sin sesión'} no recibe la lista: ${x.status}`, x.status);
  }

  [console.log, console.warn, console.error] = g;
  srv.close();
  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
