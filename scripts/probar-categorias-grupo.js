// Requerimiento «Negocios 1», opción 1: el conductor ve los mismos grupos que
// el registro. Cada categoría del panel pertenece a un solo grupo y el filtro
// por grupo busca en todas sus categorías. Los servicios no se mueven.
// Express de verdad, base en memoria (no toca nada real).
//   node scripts/probar-categorias-grupo.js
const path = require('path');
const http = require('http');
process.env.AUTH_MODE = (process.env.AUTH_MODE || 'enforce').toLowerCase();

// Las 21 categorías activas de producción (id → nombre), al 9 dic 2026.
const CATEGORIAS = {
  G9JEvhywOixtQ26H0k2h: 'Aire Acondicionado', Px5E0zYsK31KmOhaDFVr: 'Alarmas y GPS', t1CVJLrXrDKTq06CrVEL: 'Autolavado',
  UcCj4RBHroywiN2SSc4W: 'Cambio de Aceite', VCRSxAQmlnJCyZ0OKBVs: 'ESCANEO AUTOMOTRIZ', RN6RoOskCnKsH9v3ZzkI: 'Electroauto',
  p5geSGdbPscb6IJZMJgS: 'GAS', fOSmGfloqBAhm8BM1D3h: 'Latoneria y Pintura', ElndmXGHV8pql0d7pJxY: 'Limpieza de Inyectores',
  ywC3y3IwHtb8dxzDzI3Q: 'Mecanica', '87G16vobjLLFnl2YVUbG': 'Metalmecanica', '4wUydb5AmzeAPfWLwpWs': 'Neumaticos y Rines',
  goQi0fsot8jO3hHoR1K6: 'Parabrisas', '80RxtiQscVPRHOC7DhqI': 'Radiadores', '8nHYjpkYdcbzwPSZ66II': 'Revision y reparación de ECU',
  gLaeefFG7tlqMANTYDw7: 'SERVICIO DE FRENOS', bR8M6tnogRGlcHpQsedZ: 'Servicio de Dirección y Suspensión',
  gXwMtj6OfL5yUOwqLo58: 'Silenciadores y tubos de escape', HXcsZNhN2IWGzTyibdvx: 'Taller de Motos',
  umi4TXIlkADXB2ekDKAZ: 'Tapiceria Automotriz', '9WqqDOUq6xdKAvP5e5Yi': 'Tren Delantero',
};
const MEC = 'ywC3y3IwHtb8dxzDzI3Q';
const ACEITE = 'UcCj4RBHroywiN2SSc4W';
const FRENOS = 'gLaeefFG7tlqMANTYDw7';
const TREN = '9WqqDOUq6xdKAvP5e5Yi';
const DIREC = 'bR8M6tnogRGlcHpQsedZ';

let datos;
const nuevaBase = () => {
  const d = { Categorias: {}, Servicios: {}, Usuarios: {} };
  Object.entries(CATEGORIAS).forEach(([id, nombre]) => { d.Categorias[id] = { nombre, estatus: true, imageUrl: `https://img.test/${id}.jpg` }; });
  d.Categorias[ACEITE].imageUrl = 'javascript:alert(1)';
  const taller = (id) => { d.Usuarios[id] = { uid: id, typeUser: 'Taller', status: 'Aprobado', nombre: id, subscripcion_actual: { status: 'Aprobado' }, token: 'PRIVADO', rifIdFiscal: 'https://firebasestorage.googleapis.com/v0/b/x/o/documents%2Frif.pdf?alt=media&token=SECRETO', cedula: 'CEDULA' }; };
  ['t1', 't2', 't3'].forEach(taller);
  d.Usuarios.tx = { uid: 'tx', typeUser: 'Taller', status: 'Rechazado', subscripcion_actual: { status: 'Aprobado' } };
  const s = (id, uid_taller, uid_categoria, estatus = true) => { d.Servicios[id] = { uid_taller, uid_categoria, estatus, nombre_servicio: id }; };
  s('aceite', 't1', ACEITE); s('frenos', 't1', FRENOS); s('tren', 't2', TREN); s('direc', 't3', DIREC);
  s('mec1', 't2', MEC); s('mec2', 't3', MEC); s('oculto', 't1', TREN, false); s('rech', 'tx', TREN);
  return d;
};
datos = nuevaBase();

const FP = { __docId: true };
const valorDe = (id, d, c) => (c && c.__docId ? id : String(c).split('.').reduce((x, k) => (x == null ? x : x[k]), d));
const consulta = (n, f = []) => ({
  where: (c, op, v) => {
    if (op === 'in' && (!Array.isArray(v) || v.length === 0 || v.length > 30)) throw new Error(`"in" inválido (${Array.isArray(v) ? v.length : typeof v})`);
    return consulta(n, [...f, [c, op, v]]);
  },
  orderBy: () => consulta(n, f),
  limit: () => consulta(n, f),
  get: async () => {
    const docs = Object.entries(datos[n] || {})
      .filter(([id, d]) => f.every(([c, op, v]) => (op === 'in' ? v.includes(valorDe(id, d, c)) : valorDe(id, d, c) === v)))
      .map(([id, d]) => ({ id, exists: true, data: () => d }));
    return { empty: !docs.length, size: docs.length, docs, forEach: (fn) => docs.forEach(fn) };
  },
});
const db = { collection: (n) => ({ ...consulta(n), doc: (id) => ({ id, get: async () => ({ id, exists: !!(datos[n] || {})[id], data: () => (datos[n] || {})[id] }), collection: (sub) => db.collection(`${n}/${id}/${sub}`) }) }) };
const admin = { auth: () => ({ verifyIdToken: async () => { throw new Error('x'); } }), firestore: { FieldPath: { documentId: () => FP } } };
require.cache[path.resolve(__dirname, '../src/firebase.js')] = { exports: { admin, db, bucket: {} }, loaded: true, id: 'f' };
require.cache[require.resolve('firebase-admin')] = { exports: admin, loaded: true, id: 'fadm' };
require.cache[require.resolve('firebase/auth')] = { exports: { getAuth: () => ({}), signInWithEmailAndPassword: async () => ({}) }, loaded: true, id: 'fa' };

const express = require('express');
const { autenticacion } = require('../src/middlewares/auth');
const C = require('../src/services/catalogoServicios');
const H = require('../src/services/home.services');

const app = express();
app.use(express.json());
app.use('/api', autenticacion);
const rh = express.Router();
rh.post('/getServiciosPaginados', H.getServiciosPaginados);
rh.post('/getProductsByCategory', H.getProductsByCategory);
app.use('/api/home', rh);
const ru = express.Router();
ru.get('/catalogoServicios', C.obtenerCatalogo);
app.use('/api/usuarios', ru);

let fallos = 0;
const ok = (c, m, x) => { process.stdout.write(`${c ? '✔' : '✘'} ${m}\n`); if (!c) { fallos += 1; process.stdout.write(`    ${JSON.stringify(x)}\n`); } };

(async () => {
  const g = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = () => {};
  const srv = http.createServer(app);
  await new Promise((l) => srv.listen(0, '127.0.0.1', l));
  const base = `http://127.0.0.1:${srv.address().port}/api`;
  const post = async (r, body) => { const x = await fetch(base + r, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); const t = await x.text(); let d; try { d = JSON.parse(t); } catch (e) { d = t; } return { status: x.status, data: d }; };

  process.stdout.write('Cada categoría en un solo grupo\n');
  const ESPERADO = {
    mantenimiento: ['Cambio de Aceite'], frenos: ['SERVICIO DE FRENOS'],
    suspension: ['Neumaticos y Rines', 'Servicio de Dirección y Suspensión', 'Tren Delantero'],
    electrico: ['Alarmas y GPS', 'ESCANEO AUTOMOTRIZ', 'Electroauto', 'Revision y reparación de ECU'],
    climatizacion: ['Aire Acondicionado'], motor: ['Limpieza de Inyectores', 'Metalmecanica', 'Radiadores'],
    transmision: [], escape: ['Silenciadores y tubos de escape'], latoneria: ['Latoneria y Pintura'], autolavado: ['Autolavado'],
    tapiceria: ['Tapiceria Automotriz'], vidrios: ['Parabrisas'], gas: ['GAS'], motos: ['Taller de Motos'], mecanica_general: ['Mecanica'],
  };
  const cats = Object.entries(CATEGORIAS).map(([uid, nombre]) => ({ uid, nombre }));
  for (const [gid, nombres] of Object.entries(ESPERADO)) {
    const got = cats.filter((c) => C.grupoDeCategoria(c) === gid).map((c) => c.nombre).sort();
    ok(JSON.stringify(got) === JSON.stringify([...nombres].sort()), `${gid}: ${nombres.join(', ') || '(ninguna propia)'}`, got);
  }
  ok(C.CATALOGO.length === 15 && C.CATALOGO.some((x) => x.id === 'mecanica_general' && x.nombre === 'Mecánica general'), 'hay 15 grupos, con «Mecánica general»');
  ok(C.grupoDeCategoria({ uid: MEC, nombre: 'Mecanica', grupo: 'motor' }) === 'motor', 'el campo grupo de la categoría manda');
  ok(C.grupoDeCategoria({ uid: MEC, nombre: 'Mecanica', grupo: 'inventado' }) === 'mecanica_general', 'un grupo inexistente se ignora');
  ok(C.grupoDeCategoria({ uid: 'nueva', nombre: 'Cauchos y frenos de disco' }) === 'frenos', 'una categoría nueva cae por sus palabras');
  ok(C.grupoDeCategoria({ uid: 'nueva2', nombre: 'Grúas' }) === 'mecanica_general', 'si no coincide con nada, a Mecánica general');

  process.stdout.write('Catálogo público\n');
  let r = await fetch(`${base}/usuarios/catalogoServicios`).then((x) => x.json());
  const G = Object.fromEntries(r.grupos.map((x) => [x.id, x]));
  ok(r.grupos.length === 15, '15 grupos', r.grupos.length);
  const todos = r.grupos.flatMap((x) => x.uids_categoria);
  ok(todos.length === 21 && new Set(todos).size === 21, 'las 21 categorías aparecen una sola vez en los filtros', todos.length);
  ok(JSON.stringify(G.mantenimiento.uids_categoria) === JSON.stringify([ACEITE]), 'Mantenimiento ya no incluye Mecánica', G.mantenimiento.uids_categoria);
  ok(G.transmision.uids_categoria.length === 0 && G.transmision.categorias[0]?.uid === MEC, 'Caja y embrague: sin filtro propio; el formulario usa Mecánica', G.transmision);
  ok(G.mecanica_general.icono === 'wrench' && G.mecanica_general.servicios.length > 0, 'Mecánica general tiene icono y servicios para el registro');
  ok(G.frenos.imagen === `https://img.test/${FRENOS}.jpg` && G.transmision.imagen === `https://img.test/${MEC}.jpg`, 'cada grupo trae la foto de su categoría (o la de Mecánica)', [G.frenos.imagen, G.transmision.imagen]);
  ok(G.mantenimiento.imagen === '', 'una dirección de imagen que no es https se descarta', G.mantenimiento.imagen);

  process.stdout.write('Registro: categorías del negocio\n');
  let c2 = await C.categoriasDeEspecialidades([{ grupo: 'transmision' }, { grupo: 'suspension' }]);
  ok(c2.map((x) => x.uid).sort().join() === [MEC, TREN, DIREC, '4wUydb5AmzeAPfWLwpWs'].sort().join(), 'Caja y embrague → Mecánica; Suspensión → sus tres', c2);
  c2 = await C.categoriasDeEspecialidades([{ grupo: 'mantenimiento' }]);
  ok(c2.map((x) => x.uid).join() === ACEITE, 'Mantenimiento → solo Cambio de aceite', c2);

  process.stdout.write('Inicio: servicios por grupo\n');
  const nombres = (x) => (x.data.data || x.data).map((s) => s.id).sort().join();
  r = await post('/home/getServiciosPaginados', { uids_categoria: G.suspension.uids_categoria, pageSize: 50 });
  ok(r.status === 200 && nombres(r) === 'direc,tren', 'Suspensión: sus servicios publicados de talleres aprobados', r.data);
  r = await post('/home/getServiciosPaginados', { uids_categoria: G.mecanica_general.uids_categoria, pageSize: 50 });
  ok(r.status === 200 && nombres(r) === 'mec1,mec2', 'Mecánica general', r.data);
  r = await post('/home/getServiciosPaginados', { uids_categoria: [], pageSize: 50 });
  ok(r.status === 200 && r.data.totalCount === 0 && r.data.data.length === 0, 'un grupo sin categorías: lista vacía (no todos)', r.data);
  for (const malo of ['x', [1], Array(31).fill('a'), { a: 1 }]) {
    r = await post('/home/getServiciosPaginados', { uids_categoria: malo });
    ok(r.status === 400, `uids_categoria inválido (${JSON.stringify(malo).slice(0, 12)}): 400`, r.status);
  }
  r = await post('/home/getServiciosPaginados', { uid_categoria: FRENOS, pageSize: 50 });
  ok(r.status === 200 && nombres(r) === 'frenos', 'apps anteriores: una categoría sigue funcionando', r.data);
  r = await post('/home/getServiciosPaginados', { pageSize: 50 });
  ok(r.status === 200 && r.data.totalCount === 6, 'sin filtro: todos los publicados', r.data.totalCount);
  ok(!/PRIVADO|SECRETO|CEDULA/.test(JSON.stringify(r.data)), 'inicio: el taller de cada servicio sale sin token, documentos ni cédula');

  process.stdout.write('Pestaña Categorías: lista por grupo\n');
  r = await post('/home/getProductsByCategory', { uids_categoria: G.suspension.uids_categoria });
  ok(r.status === 200 && r.data.map((s) => s.id).sort().join() === 'direc,tren', 'Suspensión', r.data);
  ok(!/PRIVADO|SECRETO|CEDULA/.test(JSON.stringify(r.data)), 'Categorías: el taller sale sin token, documentos ni cédula');
  r = await post('/home/getProductsByCategory', { uids_categoria: [] });
  ok(r.status === 200 && Array.isArray(r.data) && r.data.length === 0, 'grupo sin categorías: vacío', r.data);
  r = await post('/home/getProductsByCategory', { uids_categoria: 'x' });
  ok(r.status === 400, 'inválido: 400', r.status);
  r = await post('/home/getProductsByCategory', { uid_categoria: ACEITE });
  ok(r.status === 200 && r.data.map((s) => s.id).join() === 'aceite', 'apps anteriores: por una categoría', r.data);
  datos = nuevaBase();
  for (let i = 0; i < 40; i += 1) {
    datos.Usuarios[`m${i}`] = { uid: `m${i}`, typeUser: 'Taller', status: 'Aprobado', subscripcion_actual: { status: 'Aprobado' } };
    datos.Servicios[`ms${i}`] = { uid_taller: `m${i}`, uid_categoria: MEC, estatus: true, nombre_servicio: 'mecánica' };
  }
  r = await post('/home/getProductsByCategory', { uid_categoria: MEC });
  ok(r.status === 200 && r.data.length === 42, 'una categoría con más de 30 talleres ya no sale vacía', r.data.length);

  [console.log, console.warn, console.error] = g;
  srv.close();
  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
