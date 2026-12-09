// La ficha pública de una cuenta (getUserByUid sin ser su dueño ni personal)
// no entrega documentos de identidad, enlaces a archivos sensibles ni datos
// internos de la revisión; el dueño y el personal la ven completa.
// Express de verdad, base en memoria (no toca nada real).
//   node scripts/probar-ficha-publica.js
const path = require('path');
const http = require('http');
process.env.AUTH_MODE = (process.env.AUTH_MODE || 'report').toLowerCase();

const B = 'proyecto.appspot.com';
const conClave = (ruta) => `https://firebasestorage.googleapis.com/v0/b/${B}/o/${encodeURIComponent(ruta)}?alt=media&token=abc`;
const publica = (ruta) => `https://storage.googleapis.com/${B}/${ruta}`;
const TALLER = {
  uid: 't1', typeUser: 'Taller', status: 'Aprobado', nombre: 'Taller Uno', rif: 'J-123', email: 'uno@x.test', phone: '0414',
  Direccion: 'Calle 1', ubicacion: { lat: 10, lng: -66 }, estado: 'Miranda', horarios_atencion: { lunes: '8-5' },
  image_perfil: publica('profileImages/t1_1.jpg'), fotoFrenteTaller: publica('talleres/t1/frente.jpg'),
  fotoInternaTaller: publica('talleres/t1/interior.jpg'), logotipoNegocio: publica('talleres/t1/logo.jpg'),
  rifIdFiscal: conClave('documents/t1/rif.pdf'), rifIdFiscalTodelete: 'documents/t1/rif.pdf',
  permisoOperacion: conClave('documents/t1/permiso.pdf'), fotoFrenteTallerTodelete: 'talleres/t1/frente.jpg',
  rif_verificacion: { ok: true }, cedula: 'V-1', certificador_nombre: 'Carla', motivoRechazo: 'x', scheduled_visit: '1-1-2027',
  showModalKm: true, showMaintenancePopup: true, token: 'PUSH', certificador_key: 'cert',
  subscripcion_actual: { nombre: 'GRATIS', status: 'Aprobado', comprobante: conClave('paymentcommitment/t1/pago.jpg') },
  categorias: [{ uid: 'c1', nombre: 'Frenos' }],
  galeria: [publica('talleres/t1/g1.jpg'), conClave('documents/t1/otro.pdf')],
  responsable: { nombre: 'Luis', cedula: 'V-9', scheduled_visit: 'x', rifIdFiscalTodelete: 'documents/t1/rif.pdf' },
};
const CLIENTE = {
  uid: 'ana', typeUser: 'Cliente', nombre: 'Ana', phone: '0412',
  licencia_frente_url: conClave('usuarios/ana/documentos_conductor/licencia.jpg'), cedula: 'V-2',
};
let datos = { Usuarios: { t1: TALLER, ana: CLIENTE, cert: { typeUser: 'Certificador', estado: 'Miranda' } }, Admins: {} };
const db = { collection: (n) => ({ doc: (id) => ({ get: async () => ({ id, exists: !!(datos[n] || {})[id], data: () => (datos[n] || {})[id] }) }), where: () => ({ limit: () => ({ get: async () => ({ empty: true, docs: [] }) }), get: async () => ({ empty: true, docs: [] }) }) }) };
const admin = { auth: () => ({ verifyIdToken: async (t) => { if (!t.startsWith('a.b.')) throw new Error('x'); return { uid: t.slice(4) }; }, getUser: async (uid) => ({ uid }) }) };
require.cache[path.resolve(__dirname, '../src/firebase.js')] = { exports: { admin, db, bucket: { name: B } }, loaded: true, id: 'f' };
require.cache[require.resolve('firebase/auth')] = { exports: { getAuth: () => ({}), signInWithEmailAndPassword: async () => ({}) }, loaded: true, id: 'fa' };

const express = require('express');
const auth = require('../src/middlewares/auth');
const U = require('../src/services/usuarios.services');
const app = express();
app.use(express.json());
app.use('/api', auth.autenticacion);
const r = express.Router();
r.post('/getUserByUid', U.getUserByUid);
app.use('/api/usuarios', r);

let fallos = 0;
const ok = (c, m, x) => { process.stdout.write(`${c ? '✔' : '✘'} ${m}\n`); if (!c) { fallos += 1; process.stdout.write(`    ${JSON.stringify(x)}\n`); } };

(async () => {
  const g = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = () => {};
  const srv = http.createServer(app);
  await new Promise((l) => srv.listen(0, '127.0.0.1', l));
  const url = `http://127.0.0.1:${srv.address().port}/api/usuarios/getUserByUid`;
  const pedir = async (uid, quien) => { const x = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(quien ? { Authorization: `Bearer a.b.${quien}` } : {}) }, body: JSON.stringify({ uid }) }); return { status: x.status, u: (await x.json()).userData }; };

  ok(auth.rutaDeAlmacenamiento(conClave('documents/t1/rif.pdf')) === 'documents/t1/rif.pdf', 'lee la ruta de un enlace con clave');
  ok(auth.rutaDeAlmacenamiento(publica('talleres/t1/a.jpg')) === 'talleres/t1/a.jpg', 'y de uno público');
  ok(auth.rutaDeAlmacenamiento('https://otra.web/x') === '' && auth.rutaDeAlmacenamiento(5) === '', 'lo demás no es un archivo');

  for (const [quien, nombre] of [[null, 'sin sesión'], ['ana', 'un conductor']]) {
    const { status, u } = await pedir('t1', quien);
    const texto = JSON.stringify(u);
    ok(status === 200, `${nombre}: 200`, status);
    ok(['rifIdFiscal', 'permisoOperacion', 'rif_verificacion', 'cedula', 'certificador_nombre', 'motivoRechazo', 'scheduled_visit', 'showModalKm', 'token', 'certificador_key', 'rifIdFiscalTodelete', 'fotoFrenteTallerTodelete'].every((k) => !(k in u)), `${nombre}: sin documentos ni datos internos`, Object.keys(u));
    ok(!texto.includes('documents%2F') && !texto.includes('paymentcommitment'), `${nombre}: ningún enlace a archivos sensibles, tampoco anidado`, texto);
    ok(u.subscripcion_actual && u.subscripcion_actual.nombre === 'GRATIS' && !('comprobante' in u.subscripcion_actual), `${nombre}: el plan sigue, sin el comprobante`, u.subscripcion_actual);
    ok(u.responsable && u.responsable.nombre === 'Luis' && !('cedula' in u.responsable) && !('scheduled_visit' in u.responsable) && !('rifIdFiscalTodelete' in u.responsable), `${nombre}: los datos internos tampoco salen anidados`, u.responsable);
    ok(u.galeria.length === 1 && u.galeria[0].includes('g1.jpg'), `${nombre}: en listas se quita solo el enlace sensible`, u.galeria);
    ok(['nombre', 'rif', 'email', 'phone', 'Direccion', 'estado', 'image_perfil', 'fotoFrenteTaller', 'fotoInternaTaller', 'logotipoNegocio', 'horarios_atencion', 'categorias', 'status', 'typeUser'].every((k) => k in u) && u.ubicacion.lat === 10, `${nombre}: conserva lo que muestra el detalle del taller`, Object.keys(u));
  }
  let x = await pedir('ana', 't1');
  ok(!('licencia_frente_url' in x.u) && !('cedula' in x.u) && x.u.nombre === 'Ana', 'un taller que ve a un conductor: sin su licencia ni su cédula', x.u);
  x = await pedir('t1', 't1');
  ok(x.u.rifIdFiscal === TALLER.rifIdFiscal && x.u.cedula === 'V-1' && x.u.subscripcion_actual.comprobante, 'el propio taller ve su ficha completa', Object.keys(x.u));
  x = await pedir('t1', 'cert');
  ok(x.u.rifIdFiscal === TALLER.rifIdFiscal && x.u.rifIdFiscalTodelete, 'el personal ve la ficha completa', Object.keys(x.u));
  ok(TALLER.rifIdFiscal && TALLER.subscripcion_actual.comprobante, 'el documento guardado no se modifica');

  srv.close();
  [console.log, console.warn, console.error] = g;
  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
