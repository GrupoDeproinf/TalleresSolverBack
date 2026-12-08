// Avisos push (sendNotification y notificarContactoTaller): exigen sesión
// también en modo report. sendNotification solo la usa el personal (Admin,
// Certificador, Soporte o lista Personal), con textos fijos del servidor y
// solo hacia un taller. Express de verdad y base en memoria: no toca nada real.
//   node scripts/probar-avisos-personal.js            (modo report)
//   AUTH_MODE=enforce node scripts/probar-avisos-personal.js
const path = require('path');
const http = require('http');

const MODO = (process.env.AUTH_MODE || 'report').toLowerCase();
process.env.AUTH_MODE = MODO;

const nuevaBase = () => ({
  Usuarios: {
    ana: { typeUser: 'Cliente', nombre: 'Ana', token: 'TOKEN-ANA' },
    beto: { typeUser: 'Cliente', nombre: 'Beto' },
    t1: { typeUser: 'Taller', status: 'Aprobado', nombre: 'Taller Uno', token: 'TOKEN-T1' },
    t2: { typeUser: 'Taller', status: 'Aprobado', nombre: 'Taller Dos' },
    borrado: { typeUser: 'Taller', status: 'Eliminado', nombre: 'Taller Borrado', token: 'TOKEN-BORRADO' },
    cert: { typeUser: 'Certificador', nombre: 'Certificador', token: 'TOKEN-CERT' },
    sop: { typeUser: 'Soporte', nombre: 'Soporte' },
  },
  Servicios: { s1: { uid_taller: 't1', nombre_servicio: 'Frenos' } },
  Admins: { a1: { email: 'jefe@solvers.com' } },
  // Cuentas antiguas del panel: se reconocen por su uid de Auth.
  Personal: { viejo: { activo: true, rol: 'Soporte' }, baja: { activo: false, rol: 'Soporte' } },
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
const { enviarAvisoDePersonal, PLANTILLAS } = require('../src/services/avisosPersonal');
const H = require('../src/services/home.services');

const app = express();
app.use(express.json());
// Montado igual que en src/app.js: el control va sobre /api, antes de las rutas.
app.use('/api', autenticacion);
const ru = express.Router();
ru.post('/sendNotification', enviarAvisoDePersonal);
app.use('/api/usuarios', ru);
const rh = express.Router();
rh.post('/notificarContactoTaller', H.notificarContactoTaller);
app.use('/api/home', rh);

let fallos = 0;
const ok = (c, m, x) => { process.stdout.write(`${c ? '✔' : '✘'} ${m}\n`); if (!c) { fallos += 1; process.stdout.write(`    ${JSON.stringify(x).slice(0, 700)}\n`); } };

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
  const S = '/usuarios/sendNotification';
  process.stdout.write(`Modo ${MODO}\n`);
  for (const ruta of ['/usuarios/sendNotification', '/home/notificarContactoTaller']) {
    ok(RUTAS_SIEMPRE_ENFORCE.has(ruta), `${ruta} está en la lista de rutas siempre cerradas`);
  }
  // Lo que mandan hoy el panel y la app publicados.
  const panelPago = { token: 'TOKEN-T1', title: 'Pago validado', body: 'Hola, se ha validado su pago exitosamente', secretCode: 'Validar codigo' };
  const appAprobar = { token: 'TOKEN-T1', title: 'Notificación de Aprobación de Taller', body: '¡Felicitaciones! Su taller ha sido aprobado con éxito.', secretCode: 'Aprovado Taller' };

  process.stdout.write('Quien no es personal: se bloquea y no sale ningún aviso\n');
  for (const [nombre, quien, cuerpo, esperado, ruta] of [
    ['sin sesión', null, panelPago, 401],
    ['sin sesión, con uid_destino', null, { uid_destino: 't1', title: 'Pago validado' }, 401],
    ['sin sesión, ruta en mayúsculas', null, panelPago, 401, '/usuarios/SENDNOTIFICATION/'],
    ['sesión inválida', 'Bearer no.es.valido', panelPago, 401],
    ['panel antiguo (Bearer <uid>)', 'Bearer cert', panelPago, 401],
    ['un conductor con uid_destino', 'ana', { uid_destino: 't1', title: 'Pago validado', body: 'x' }, 403],
    ['un conductor con token', 'ana', panelPago, 403],
    ['un taller a otro taller', 't2', { uid_destino: 't1', title: 'Taller aprobado' }, 403],
    ['un taller a sí mismo', 't1', { uid_destino: 't1', title: 'Pago validado' }, 403],
    ['cuenta de la lista de personal dada de baja', 'baja', panelPago, 403],
    ['cuenta con sesión pero sin ficha ni lista', 'fantasma', panelPago, 403],
  ]) {
    reiniciar();
    const antes = foto();
    const x = await llamar(ruta || S, quien, cuerpo);
    ok(x.status === esperado && enviados.length === 0 && foto() === antes, `${nombre}: ${esperado} y 0 avisos`, { x, enviados });
  }

  process.stdout.write('Personal: solo avisos conocidos, con el texto del servidor, y solo a un taller\n');
  for (const [nombre, quien] of [['administrador', 'jefe'], ['certificador', 'cert'], ['soporte', 'sop'], ['cuenta antigua de la lista de personal', 'viejo']]) {
    reiniciar();
    const x = await llamar(S, quien, panelPago);
    ok(x.status === 200 && enviados.length === 1 && enviados[0].token === 'TOKEN-T1', `${nombre}: el aviso del panel sale como hasta ahora`, { x, enviados });
  }
  for (const titulo of Object.keys(PLANTILLAS)) {
    reiniciar();
    const x = await llamar(S, 'jefe', { uid_destino: 't1', title: titulo, body: 'TEXTO INVENTADO', secretCode: 'INVENTADO' });
    const m = enviados[0] || { notification: {}, data: {} };
    ok(x.status === 200 && enviados.length === 1 && m.token === 'TOKEN-T1' && m.notification.title === titulo && m.notification.body === PLANTILLAS[titulo].body && m.data.secretCode === PLANTILLAS[titulo].secretCode,
      `«${titulo}» con uid_destino: llega con el texto del servidor, no con el enviado`, { x, m });
  }
  reiniciar();
  let x = await llamar(S, 'cert', appAprobar);
  ok(x.status === 200 && enviados.length === 1 && enviados[0].notification.body === appAprobar.body && enviados[0].data.secretCode === 'Aprovado Taller', 'el aviso de la app del certificador sale igual que hasta ahora', { x, enviados });

  for (const [nombre, cuerpo, esperado] of [
    ['título que no existe', { uid_destino: 't1', title: 'Gana un premio', body: 'Entra en este enlace' }, 400],
    ['título conocido con espacios y mayúsculas distintas', { uid_destino: 't1', title: 'PAGO VALIDADO' }, 400],
    ['sin título', { uid_destino: 't1', body: 'hola' }, 400],
    ['título en forma de objeto', { uid_destino: 't1', title: { a: 1 } }, 400],
    ['título «constructor»', { uid_destino: 't1', title: 'constructor' }, 400],
    ['destinatario conductor (uid_destino)', { uid_destino: 'ana', title: 'Pago validado' }, 400],
    ['destinatario conductor (token)', { token: 'TOKEN-ANA', title: 'Pago validado' }, 400],
    ['destinatario certificador (token)', { token: 'TOKEN-CERT', title: 'Pago validado' }, 400],
    ['destinatario que no existe', { uid_destino: 'nadie', title: 'Pago validado' }, 400],
    ['taller eliminado', { uid_destino: 'borrado', title: 'Pago validado' }, 400],
    ['token que no es de nadie', { token: 'TOKEN-DESCONOCIDO', title: 'Pago validado' }, 400],
    ['taller sin notificaciones activas', { uid_destino: 't2', title: 'Pago validado' }, 200],
    ['sin destinatario', { title: 'Pago validado' }, 200],
    ['uid_destino en forma de lista y sin token', { uid_destino: ['t1'], title: 'Pago validado' }, 200],
  ]) {
    reiniciar();
    x = await llamar(S, 'jefe', cuerpo);
    ok(x.status === esperado && enviados.length === 0, `${nombre}: ${esperado} y 0 avisos`, { x, enviados });
  }
  reiniciar();
  x = await llamar(S, 'jefe', { uid_destino: 't1', token: 'TOKEN-ANA', title: 'Pago validado' });
  ok(x.status === 200 && enviados.length === 1 && enviados[0].token === 'TOKEN-T1', 'con uid_destino y token a la vez manda el uid_destino (el token se ignora)', { x, enviados });

  process.stdout.write('Aviso de contacto a un taller\n');
  const C = '/home/notificarContactoTaller';
  for (const [nombre, quien, ruta] of [['sin sesión', null, C], ['sin sesión, en mayúsculas', null, '/home/NOTIFICARCONTACTOTALLER'], ['sesión inválida', 'Bearer no.es.valido', C]]) {
    reiniciar();
    x = await llamar(ruta, quien, { uid_taller: 't1', nombre_servicio: 'Frenos' });
    ok(x.status === 401 && enviados.length === 0, `${nombre}: 401 y 0 avisos`, { x, enviados });
  }
  reiniciar(); H.reiniciarLimiteContacto();
  x = await llamar(C, 'ana', { uid_taller: 't1', nombre_servicio: 'Frenos' });
  ok(x.status === 200 && x.data.enviado === true && enviados.length === 1 && enviados[0].token === 'TOKEN-T1' && enviados[0].notification.title === 'Contacto de Usuario' && enviados[0].notification.body.includes('Frenos'), 'un conductor con sesión: el taller recibe el aviso con el nombre de su servicio', { x, enviados });
  x = await llamar(C, 'ana', { uid_taller: 't1', nombre_servicio: 'Frenos' });
  ok(x.status === 200 && x.data.enviado === false && x.data.limitado === true && enviados.length === 1, 'la misma persona repite enseguida: responde bien pero no sale otro aviso', { x, enviados });
  x = await llamar(C, 'beto', { uid_taller: 't1' });
  ok(x.status === 200 && x.data.enviado === true && enviados.length === 2, 'otra persona sí puede avisar al mismo taller', { x, enviados });
  reiniciar(); H.reiniciarLimiteContacto();
  x = await llamar(C, 'ana', { uid_taller: 't1', nombre_servicio: 'GANASTE UN PREMIO entra aquí' });
  ok(x.status === 200 && enviados.length === 1 && !enviados[0].notification.body.includes('PREMIO') && enviados[0].notification.body === 'Hola, un usuario está interesado en contactarte.', 'un nombre de servicio que no es del taller no aparece en el aviso', enviados);
  reiniciar(); H.reiniciarLimiteContacto();
  x = await llamar(C, 'ana', { uid_taller: 'cert' });
  ok(x.status === 200 && x.data.enviado === false && enviados.length === 0, 'el destinatario no es un taller: no sale aviso', { x, enviados });
  x = await llamar(C, 'ana', { uid_taller: ['t1'] });
  ok(x.status === 400 && enviados.length === 0, 'uid_taller en forma de lista: 400', x);

  process.stdout.write('Límites del aviso de contacto (función pura)\n');
  H.reiniciarLimiteContacto();
  const t0 = 1000000;
  ok(H.contactoPermitido('a', 'T', t0) === true && H.contactoPermitido('a', 'T', t0 + 9 * 60000) === false, 'misma persona y taller: no antes de 10 minutos', null);
  ok(H.contactoPermitido('a', 'T', t0 + 10 * 60000) === true, 'misma persona y taller: sí pasados 10 minutos', null);
  ok(H.contactoPermitido('a', 'OTRO', t0 + 1) === true, 'misma persona, otro taller: sí', null);
  H.reiniciarLimiteContacto();
  let pasaron = 0;
  for (let i = 0; i < 30; i += 1) if (H.contactoPermitido(`p${i}`, 'T', t0 + i)) pasaron += 1;
  ok(pasaron === 20, 'un taller recibe como mucho 20 avisos por hora entre todos', pasaron);
  ok(H.contactoPermitido('nuevo', 'T', t0 + 59 * 60000) === false && H.contactoPermitido('nuevo', 'T', t0 + 61 * 60000) === true, 'pasada la hora vuelve a recibir', null);
  ok(H.contactoPermitido('p25', 'T2', t0) === true, 'el tope de un taller no afecta a otro', null);

  [console.log, console.warn, console.error] = g;
  srv.close();
  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
