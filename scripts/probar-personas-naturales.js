// Personas naturales y servicio a domicilio («Negocios 2 y 3»): reglas,
// estatus, privacidad de la base y de la identidad, filtro por modalidad y
// borrado de la selfie. Base en memoria (no toca nada real).
//   node scripts/probar-personas-naturales.js            (modo enforce)
//   AUTH_MODE=report node scripts/probar-personas-naturales.js
const path = require('path');

const MODO = (process.env.AUTH_MODE || 'enforce').toLowerCase();
process.env.AUTH_MODE = MODO;

const B = 'prueba';
const priv = (uid, k) => `https://firebasestorage.googleapis.com/v0/b/${B}/o/${encodeURIComponent(`documents/${uid}/${k}.jpg`)}?alt=media&token=t`;
const pub = (uid, k) => `https://storage.googleapis.com/${B}/businessImages/${uid}/${k}.jpg`;
const DIA = 24 * 60 * 60 * 1000;
const selfie = (uid, n = 1) => `documents/${uid}/selfieCedula-${n}.jpg`;
const JPG = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1]).toString('base64');
const sub = { subscripcion_actual: { status: 'Aprobado', cantidad_servicios: '5' } };
const nuevaBase = () => ({
  Admins: { a1: { email: 'jefe@solvers.test' } },
  Usuarios: {
    ana: { typeUser: 'Cliente', nombre: 'Ana' },
    cert: { typeUser: 'Certificador', nombre: 'Carla', estado: ['Miranda'] },
    // Persona natural que solo atiende a domicilio, pendiente en Miranda.
    nat: {
      uid: 'nat', typeUser: 'Taller', status: 'En espera por aprobación', estado: 'Miranda', nombre: 'Mecánico Luis',
      tipo_persona: 'natural', modalidad: 'domicilio', alcance_km: 15, zona: 'Baruta', nombres: 'Luis Pérez', cedula: 'V-12345678',
      rif: 'V-12345678-9', rifIdFiscal: priv('nat', 'rifIdFiscal'), selfieCedula: selfie('nat'), fotoEquipo: priv('nat', 'fotoEquipo'),
      Direccion: 'Calle de su casa 1', ubicacion: { lat: 10.48, lng: -66.85 }, lat: 10.48, lng: -66.85, ...sub,
    },
    // Lo mismo, pero en otra zona.
    natLejos: { typeUser: 'Taller', status: 'En espera por aprobación', estado: 'Zulia', tipo_persona: 'natural', selfieCedula: selfie('natLejos') },
    // Empresa con local y a domicilio, aprobada.
    amb: {
      uid: 'amb', typeUser: 'Taller', status: 'Aprobado', estado: 'Miranda', nombre: 'Taller Ambos', rif: 'J-1', modalidad: 'ambos', alcance_km: 5, zona: 'Chacao',
      Direccion: 'Av. 1', ubicacion: { lat: 10.50, lng: -66.85 }, ...sub,
    },
    // Empresa clásica (sin campos nuevos), aprobada.
    loc: { uid: 'loc', typeUser: 'Taller', status: 'Aprobado', estado: 'Miranda', nombre: 'Taller Local', rif: 'J-2', Direccion: 'Av. 2', ubicacion: { lat: 10.49, lng: -66.85 }, ...sub },
    // Natural aprobado (a domicilio) con la base cerca.
    dom: { uid: 'dom', typeUser: 'Taller', status: 'Aprobado', estado: 'Miranda', nombre: 'Luisa a domicilio', tipo_persona: 'natural', modalidad: 'domicilio', alcance_km: 3, zona: 'Baruta', rif: 'V-9', Direccion: 'Su casa', ubicacion: { lat: 10.4801, lng: -66.8501 }, ...sub },
  },
  Servicios: {
    sAmbLocal: { uid_taller: 'amb', nombre_servicio: 'Frenos', estatus: true, modalidad: 'local' },
    sAmbDom: { uid_taller: 'amb', nombre_servicio: 'Batería', estatus: true, modalidad: 'domicilio' },
    sAmbPanel: { uid_taller: 'amb', nombre_servicio: 'Aceite', estatus: true, typeService: 'domicilio' },
    sLoc: { uid_taller: 'loc', nombre_servicio: 'Alineación', estatus: true },
    sDom: { uid_taller: 'dom', nombre_servicio: 'Cambio de aceite a domicilio', estatus: true, modalidad: 'domicilio' },
  },
});
let datos = nuevaBase();
const FP = { __docId: true };
const campo = (id, o, r) => (r && r.__docId ? id : String(r).split('.').reduce((x, k) => (x == null ? x : x[k]), o));
const cumple = (id, d, [c, op, v]) => {
  const x = campo(id, d, c);
  if (op === 'in') return v.includes(x);
  if (op === '>') return x != null && x > v;
  return x === v;
};
const consulta = (n, f = []) => ({
  where: (c, op, v) => consulta(n, [...f, [c, op, v]]),
  limit: () => consulta(n, f),
  orderBy: () => consulta(n, f),
  get: async () => {
    const docs = Object.entries(datos[n] || {})
      .filter(([id, d]) => f.every((x) => cumple(id, d, x)))
      .map(([id, d]) => ({ id, ref: refDe(n, id), data: () => d }));
    return { empty: docs.length === 0, size: docs.length, docs, forEach: (fn) => docs.forEach(fn) };
  },
});
const BORRAR = { __borrar: true };
const aplicar = (obj, c) => {
  const o = { ...obj };
  Object.entries(c).forEach(([k, v]) => {
    if (v === BORRAR) delete o[k];
    else if (v && v.__union) o[k] = [...new Set([...(Array.isArray(o[k]) ? o[k] : []), ...v.__union])];
    else o[k] = v;
  });
  return o;
};
const refDe = (n, id) => ({
  id,
  get: async () => ({ id, exists: !!(datos[n] || {})[id], data: () => (datos[n] || {})[id] }),
  create: async (c) => {
    if ((datos[n] || {})[id]) { const e = new Error('6 ALREADY_EXISTS'); e.code = 6; throw e; }
    (datos[n] = datos[n] || {})[id] = c;
    if (crearYAgotar) { crearYAgotar = false; const e = new Error('4 DEADLINE_EXCEEDED'); e.code = 4; throw e; }
  },
  update: async (c) => { datos[n][id] = aplicar(datos[n][id], c); },
  set: async (c, o) => { (datos[n] = datos[n] || {})[id] = o && o.merge ? aplicar(datos[n][id] || {}, c) : c; },
  delete: async () => { delete datos[n][id]; },
  collection: (s) => db.collection(`${n}/${id}/${s}`),
});
const db = {
  collection: (n) => ({ ...consulta(n), doc: (id) => refDe(n, id), add: async (d) => { const id = `n${Object.keys(datos[n] || {}).length + 1}`; (datos[n] = datos[n] || {})[id] = d; return refDe(n, id); } }),
  runTransaction: async (fn) => fn({ get: (ref) => ref.get(), update: (ref, c) => { datos[ref._n || 'Usuarios'][ref.id] = aplicar(datos[ref._n || 'Usuarios'][ref.id], c); } }),
  batch: () => { const ops = []; return { update: (r, c) => ops.push([r, c]), commit: async () => { for (const [r, c] of ops) await r.update(c); } }; },
};
let borrados = [];
const cuentas = [];
const admin = {
  auth: () => ({
    verifyIdToken: async (t) => { const uid = t.replace(/^a\.b\./, ''); return uid === 'jefe' ? { uid, email: 'jefe@solvers.test' } : { uid }; },
    getUser: async (uid) => ({ uid }),
    getUserByEmail: async () => { const e = new Error('no'); e.code = 'auth/user-not-found'; throw e; },
    createUser: async (p) => { cuentas.push(p.email); return { uid: `reg${cuentas.length}` }; },
    updateUser: async (uid) => ({ uid }),
  }),
  firestore: Object.assign(() => db, { FieldValue: { delete: () => BORRAR, arrayUnion: (...v) => ({ __union: v }) }, FieldPath: { documentId: () => FP } }),
};
const subidas = [];
let fallarSubida = 0;
let saltarSubidas = 0; // deja pasar N subidas antes de aplicar fallarSubida
let crearYAgotar = false; // create guarda y luego lanza DEADLINE_EXCEEDED
const bucket = { name: B, getFiles: async () => [[]], file: (r) => ({
  save: async (b, o) => {
    if (fallarSubida > 0 && saltarSubidas > 0) saltarSubidas -= 1;
    else if (fallarSubida > 0) { fallarSubida -= 1; throw new Error('subida fallida simulada'); }
    await new Promise((ok) => setImmediate(ok));
    subidas.push({ r, o });
  }, makePrivate: async () => {}, delete: async () => { borrados.push(r); },
  getSignedUrl: async (o) => [`https://firmado.test/${r}?vence=${o.expires}`],
}) };
require.cache[path.resolve(__dirname, '../src/firebase.js')] = { exports: { admin, db, bucket }, loaded: true, id: 'f' };
require.cache[require.resolve('firebase-admin')] = { exports: admin, loaded: true, id: 'fadm' };
require.cache[require.resolve('firebase/auth')] = { exports: { getAuth: () => ({}), signInWithEmailAndPassword: async () => ({}) }, loaded: true, id: 'fa' };

const { autenticacion } = require('../src/middlewares/auth');
const U = require('../src/services/usuarios.services');
const H = require('../src/services/home.services');
const Dst = require('../src/services/distance.services');
const N = require('../src/services/perfilNegocio');
const { borrarSelfiesVencidas, verSelfieCedula, esRutaSelfie } = require('../src/services/selfieCedula');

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
const vistos = [];
const L = async (...a) => {
  const g = [console.warn, console.error, console.log];
  console.warn = () => {}; console.error = () => {};
  console.log = (m) => { if (typeof m === 'string' && m.startsWith('[selfie]')) vistos.push(m); };
  try { return await llamar(...a); } finally { [console.warn, console.error, console.log] = g; }
};

let fallos = 0;
const ok = (c, m, x) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) { fallos += 1; console.log('   ', JSON.stringify(x)); } };

(async () => {
  console.log(`Modo ${MODO}`);
  let r;

  console.log('Reglas');
  ok(N.limpiarCedula('v12.345.678') === 'V-12345678' && N.limpiarCedula('E-123456') === 'E-123456' && N.limpiarCedula('J-123') === null, 'cédula V o E con número');
  ok(N.limpiarDatosNegocio({ modalidad: 'casa' }).error && N.limpiarDatosNegocio({ tipo_persona: 'x' }).error && N.limpiarDatosNegocio({ alcance_km: 0 }).error && N.limpiarDatosNegocio({ alcance_km: 101 }).error && N.limpiarDatosNegocio({ alcance_km: 2.5 }).error, 'valores no válidos se rechazan');
  ok(N.limpiarDatosNegocio({ tipo_persona: 'natural', cedula: 'J-1' }).error && N.limpiarDatosNegocio({ cedula: 'J-1' }).campos.cedula === 'J-1', 'cédula mal escrita: error solo si se declara persona natural (apps anteriores siguen igual)');
  const c = N.limpiarDatosNegocio({ tipo_persona: 'natural', modalidad: 'domicilio', alcance_km: '12', zona: '  Baruta ', nombres: 'Luis  Pérez', cedula: 'v-1234567', otro: 1 }).campos;
  ok(c.alcance_km === 12 && c.zona === 'Baruta' && c.nombres === 'Luis Pérez' && c.cedula === 'V-1234567' && !('otro' in c), 'limpia y convierte', c);
  ok(Object.keys(N.limpiarDatosNegocio({}).campos).length === 0, 'sin datos nuevos no cambia nada');
  const base = { rifIdFiscal: 'x' };
  ok(N.faltantesParaRevision({ ...base, fotoFrenteTaller: 'f', fotoInternaTaller: 'i' }).length === 0, 'empresa con local (como hoy): RIF + fotos del local');
  ok(N.faltantesParaRevision({ ...base }).join() === 'Foto del frente del local,Foto del interior del local', 'sin fotos del local: faltan', N.faltantesParaRevision(base));
  ok(N.faltantesParaRevision({ ...base, modalidad: 'domicilio', fotoEquipo: 'e', zona: 'Z', alcance_km: 5 }).length === 0, 'solo a domicilio: foto del equipo en lugar de las del local');
  ok(N.faltantesParaRevision({ ...base, modalidad: 'domicilio' }).join() === 'Foto de tu equipo de trabajo,Zona donde atiendes,Distancia que recorres', 'a domicilio sin equipo, zona ni alcance', N.faltantesParaRevision({ ...base, modalidad: 'domicilio' }));
  ok(N.faltantesParaRevision({ ...base, modalidad: 'ambos', fotoFrenteTaller: 'f', fotoInternaTaller: 'i', zona: 'Z', alcance_km: 5 }).length === 0, 'ambos: fotos del local (sin foto del equipo), zona y alcance');
  ok(N.faltantesParaRevision({ ...base, tipo_persona: 'natural', fotoFrenteTaller: 'f', fotoInternaTaller: 'i' }).join() === 'Nombres y apellidos,Número de cédula,Selfie con la cédula', 'persona natural: nombres, cédula y selfie');
  ok(N.faltantesParaRevision({ ...base, tipo_persona: 'natural', nombres: 'L', cedula: 'V-12345', fotoFrenteTaller: 'f', fotoInternaTaller: 'i', identidad_revisada: { resultado: 'Aprobado', cedula: 'V-12345' } }).length === 0, 'tras aprobar, la selfie borrada no vuelve a faltar');
  ok(N.faltantesParaRevision({ ...base, tipo_persona: 'natural', nombres: 'L', cedula: 'V-99999', fotoFrenteTaller: 'f', fotoInternaTaller: 'i', identidad_revisada: { resultado: 'Aprobado', cedula: 'V-12345' } }).join() === 'Selfie con la cédula', 'con otra cédula, la aprobación anterior no vale');
  ok(N.faltantesParaRevision({ ...base, tipo_persona: 'natural', nombres: 'Luis', cedula: 'J-1', selfieCedula: 's', fotoFrenteTaller: 'f', fotoInternaTaller: 'i' }).join() === 'Número de cédula', 'persona natural con una cédula mal escrita guardada: no pasa a revisión');
  ok(N.cambioDeCedulaBloqueado({ tipo_persona: 'natural', identidad_revisada: { resultado: 'Aprobado', cedula: 'V-1234567' } }, { cedula: 'V-7654321' }) && !N.cambioDeCedulaBloqueado({ tipo_persona: 'natural', identidad_revisada: { resultado: 'Aprobado', cedula: 'V-1234567' } }, { cedula: 'V-1234567' }) && !N.cambioDeCedulaBloqueado({ identidad_revisada: { resultado: 'Aprobado', cedula: 'V-1' } }, { cedula: 'J-2' }), 'una persona natural verificada no cambia su cédula desde la app; una empresa sí');
  ok(!N.servicioDisponible({ typeService: 'domicilio' }, { modalidad: 'local' }) && !N.servicioDisponible({ modalidad: 'local' }, { modalidad: 'domicilio' }) && N.servicioDisponible({ typeService: 'ambos' }, { modalidad: 'local' }) && N.servicioDisponible({}, {}), 'un servicio solo se ofrece si el negocio presta esa modalidad');
  ok(N.modalidadDeServicio({ modalidad: 'ambos', typeService: 'local' }) === 'local', 'si el panel cambió typeService, manda el panel');
  ok(N.modalidadParaGuardar('domicilio', { modalidad: 'local' }) === 'local' && N.modalidadParaGuardar('local', { modalidad: 'domicilio' }) === 'domicilio', 'un servicio no puede ser más amplio que el negocio');
  ok(N.modalidadParaGuardar('ambos', { modalidad: 'ambos' }) === 'ambos' && N.modalidadParaGuardar(undefined, { modalidad: 'ambos' }, { typeService: 'domicilio' }) === 'domicilio' && N.modalidadParaGuardar(undefined, { modalidad: 'ambos' }) === 'local', 'negocio con ambas: la pedida, la que tenía o local');
  ok(N.distanciaPublica(0.3, { modalidad: 'domicilio' }) === 2 && N.distanciaPublica(4.1, { modalidad: 'domicilio' }) === 6 && N.distanciaPublica(4.1, { modalidad: 'ambos' }) === 4.1, 'distancia aproximada (múltiplos de 2 km) solo para quien no tiene local');
  const ahora = Date.now();
  ok(N.selfieVencida({ selfieCedula: 'x', identidad_revisada: { selfie: 'x', fecha: new Date(ahora - 31 * DIA) } }, ahora) && !N.selfieVencida({ selfieCedula: 'x', identidad_revisada: { selfie: 'x', fecha: new Date(ahora - 29 * DIA) } }, ahora), 'selfie: vence 30 días después de la decisión');
  ok(!N.selfieVencida({ selfieCedula: 'nueva', selfie_subida_en: new Date(ahora - 2 * DIA), identidad_revisada: { selfie: 'vieja', fecha: new Date(ahora - 60 * DIA) } }, ahora), 'una selfie subida después de la decisión no hereda su fecha');
  ok(esRutaSelfie('nat', 'documents/nat/selfieCedula-1-ab.jpg') && !esRutaSelfie('nat', 'documents/otro/selfieCedula-1.jpg') && !esRutaSelfie('nat', 'documents/nat/rifIdFiscal.pdf') && !esRutaSelfie('nat', 'documents/nat/selfieCedula-../../x') && !esRutaSelfie('a/b', 'documents/a/b/selfieCedula-1.jpg'), 'ruta de selfie: solo la carpeta del propio negocio');
  ok(N.selfieVencida({ selfieCedula: 'x', selfie_subida_en: new Date(ahora - 91 * DIA) }, ahora) && !N.selfieVencida({ selfieCedula: 'x', selfie_subida_en: new Date(ahora - 60 * DIA) }, ahora) && !N.selfieVencida({ selfieCedula: 'x' }, ahora), 'sin decisión: a los 90 días de subirla; sin fechas, nunca sola');

  console.log('Ficha pública');
  for (const [quien, nombre] of [[null, 'sin sesión'], ['ana', 'un conductor']]) {
    r = await L('/usuarios/getUserByUid', U.getUserByUid, quien, { uid: 'nat' });
    const u = r.data.userData || {};
    ok(r.status === 200 && !['Direccion', 'ubicacion', 'lat', 'lng'].some((k) => k in u), `${nombre}: solo a domicilio, sin dirección ni coordenadas`, Object.keys(u));
    ok(u.zona === 'Baruta' && u.alcance_km === 15 && u.modalidad === 'domicilio' && u.nombre === 'Mecánico Luis', `${nombre}: con zona, alcance y nombre comercial`, u);
    ok(!['rif', 'nombres', 'cedula', 'selfieCedula', 'fotoEquipo', 'rifIdFiscal'].some((k) => k in u), `${nombre}: persona natural sin RIF, nombres, cédula, selfie ni foto del equipo`, Object.keys(u));
  }
  r = await L('/usuarios/getUserByUid', U.getUserByUid, 'ana', { uid: 'amb' });
  ok(r.data.userData.Direccion === 'Av. 1' && r.data.userData.ubicacion && r.data.userData.rif === 'J-1', 'empresa con local y a domicilio: dirección y RIF visibles como hoy', r.data.userData);
  r = await L('/usuarios/getUserByUid', U.getUserByUid, 'nat', { uid: 'nat' });
  ok(r.data.userData.selfieCedula && r.data.userData.Direccion && r.data.userData.cedula, 'el propio negocio ve todo', Object.keys(r.data.userData));
  r = await L('/usuarios/getUserByUid', U.getUserByUid, 'cert', { uid: 'natLejos' });
  ok(!('selfieCedula' in r.data.userData), 'un negocio de otra zona: el certificador no recibe ni la ruta de la selfie', Object.keys(r.data.userData));

  console.log('Ver la selfie: enlace temporal');
  const ver = (quien, uid) => L('/usuarios/selfieCedula', verSelfieCedula, quien, { uid });
  vistos.length = 0;
  r = await ver('nat', 'nat');
  ok(r.status === 200 && r.data.url.includes(selfie('nat')) && vistos.length === 0, 'el propio negocio: enlace (sin registro)', r);
  const vence = Number(new URL(r.data.url).searchParams.get('vence'));
  ok(vence - Date.now() <= 5 * 60 * 1000 + 1000 && vence - Date.now() > 4 * 60 * 1000, 'el enlace dura 5 minutos', vence - Date.now());
  r = await ver('cert', 'nat');
  ok(r.status === 200 && vistos.length === 1 && vistos[0].includes('nat') && vistos[0].includes('cert'), 'el certificador de su zona: enlace, y queda registrado', vistos);
  r = await ver('cert', 'natLejos');
  ok(r.status === 403 && vistos.length === 1, 'el certificador de otra zona: 403', r);
  r = await ver('jefe', 'natLejos');
  ok(r.status === 200 && vistos.length === 2, 'el administrador: enlace, y queda registrado', vistos);
  r = await ver('ana', 'nat');
  ok(r.status === 403, 'un conductor: 403', r);
  r = await ver('amb', 'nat');
  ok(r.status === 403, 'otro negocio: 403', r);
  r = await ver(null, 'nat');
  ok(r.status === 401, 'sin sesión: 401 (también en modo report)', r);
  r = await ver('loc', 'loc');
  ok(r.status === 404, 'sin selfie: 404', r);
  datos.Usuarios.loc.selfieCedula = 'documents/otro/selfieCedula-1.jpg';
  r = await ver('loc', 'loc');
  ok(r.status === 404, 'una ruta de otra carpeta guardada en la ficha: no se firma', r);
  datos = nuevaBase();

  console.log('Inicio: filtro por modalidad y distancia');
  const lista = async (body) => (await L('/home/getServiciosPaginados', H.getServiciosPaginados, 'ana', { pageSize: 50, ...body })).data;
  const ids = (d) => (d.data || []).map((s) => s.id).sort().join();
  const cerca = { latitude: 10.4805, longitude: -66.85 };
  r = await lista({});
  ok(ids(r) === 'sAmbDom,sAmbLocal,sAmbPanel,sDom,sLoc', 'sin filtro: todos (como hoy)', ids(r));
  ok(r.data.find((s) => s.id === 'sLoc').modalidad === 'local' && r.data.find((s) => s.id === 'sAmbPanel').modalidad === 'domicilio', 'cada servicio dice su modalidad (servicio viejo: local; del panel: su typeService)', r.data.map((s) => [s.id, s.modalidad]));
  r = await lista({ modalidad: 'local' });
  ok(ids(r) === 'sAmbLocal,sLoc', 'en un local: sin los de domicilio ni el negocio que no tiene local', ids(r));
  r = await lista({ modalidad: 'domicilio', ...cerca });
  ok(ids(r) === 'sAmbDom,sAmbPanel,sDom', 'a domicilio y dentro de lo que recorren', ids(r));
  const dom = r.data.find((s) => s.id === 'sDom');
  ok(dom._distanceKm === 2 && !('ubicacion' in dom.taller) && !('Direccion' in dom.taller), 'negocio solo a domicilio: distancia aproximada y sin su base', { d: dom._distanceKm, t: Object.keys(dom.taller) });
  r = await lista({ modalidad: 'domicilio', latitude: 10.60, longitude: -66.85 });
  ok(ids(r) === '', 'conductor lejos (≈13 km): ninguno le llega', ids(r));
  r = await lista(cerca);
  ok(r.data.find((s) => s.id === 'sLoc')._distanceKm < 2 && r.data.find((s) => s.id === 'sLoc')._distanceKm !== 2, 'negocio con local: distancia exacta como hoy');
  datos.Usuarios.amb.modalidad = 'local';
  r = await lista({});
  ok(ids(r) === 'sAmbLocal,sDom,sLoc', 'el negocio deja de ir a domicilio: sus servicios a domicilio dejan de salir, también sin filtro', ids(r));
  const cat = async (u) => (await L('/home/getProductsByCategory', H.getProductsByCategory, 'ana', { uid_categoria: u })).data;
  Object.values(datos.Servicios).forEach((sv) => { sv.uid_categoria = 'c1'; });
  ok((await cat('c1')).map((x) => x.id).sort().join() === 'sAmbLocal,sDom,sLoc', 'lo mismo en la pestaña Categorías', (await cat('c1')).map((x) => x.id));
  datos = nuevaBase();

  console.log('Mapa');
  const mapa = async (h) => { const g = [console.log, console.warn]; console.log = console.warn = () => {}; try { return await new Promise((res) => h({ body: { lat: 10.48, lng: -66.85, radio: 50 }, sesion: null }, resFalsa(res))); } finally { [console.log, console.warn] = g; } };
  r = await mapa(Dst.getNearby);
  ok(r.status === 200 && r.data.talleres.every((t) => t.modalidad !== 'domicilio') && r.data.talleres.some((t) => t.id === 'amb'), 'talleres cercanos: sin los de solo domicilio', (r.data.talleres || []).map((t) => t.id));
  r = await mapa(Dst.getNearbyWithCategories);
  ok(r.status === 200 && r.data.talleres.every((t) => t.id !== 'dom' && t.id !== 'nat'), 'mapa por categorías: tampoco', (r.data.talleres || []).map((t) => t.id));

  console.log('Guardar datos del negocio');
  datos = nuevaBase();
  r = await L('/usuarios/UpdateTallerUsuarioDocs', U.UpdateTallerUsuarioDocs, 'amb', { uid: 'amb', modalidad: 'a pie' });
  ok(r.status === 400 && datos.Usuarios.amb.modalidad === 'ambos', 'modalidad no válida: 400 y no cambia nada', r);
  datos.Usuarios.nuevo = { typeUser: 'Taller', status: 'En espera de documentos', rifIdFiscal: priv('nuevo', 'rifIdFiscal') };
  r = await L('/usuarios/UpdateTallerUsuarioDocs', U.UpdateTallerUsuarioDocs, 'nuevo', { uid: 'nuevo', tipo_persona: 'natural', modalidad: 'domicilio', alcance_km: 10, zona: 'El Hatillo', nombres: 'Pedro Gil', cedula: 'V-7654321' });
  ok(r.status === 201 && datos.Usuarios.nuevo.status === 'En espera de documentos' && datos.Usuarios.nuevo.cedula === 'V-7654321', 'sin selfie ni foto del equipo: sigue esperando documentos', datos.Usuarios.nuevo);
  r = await L('/usuarios/UpdateTallerUsuarioDocs', U.UpdateTallerUsuarioDocs, 'nuevo', { uid: 'nuevo', selfieCedula: priv('nuevo', 'selfieCedula') });
  ok(r.status === 400 && !datos.Usuarios.nuevo.selfieCedula, 'una selfie que no es foto (p. ej. un enlace): 400', r);
  subidas.length = 0;
  r = await L('/usuarios/UpdateTallerUsuarioDocs', U.UpdateTallerUsuarioDocs, 'nuevo', { uid: 'nuevo', selfieCedula: JPG, fotoEquipo: priv('nuevo', 'fotoEquipo') });
  const s1 = datos.Usuarios.nuevo.selfieCedula;
  ok(r.status === 201 && datos.Usuarios.nuevo.status === 'En espera por aprobación' && datos.Usuarios.nuevo.rifIdFiscal, 'con selfie y foto del equipo pasa a revisión, sin borrar el RIF que no vino', datos.Usuarios.nuevo);
  ok(esRutaSelfie('nuevo', s1) && datos.Usuarios.nuevo.selfie_subida_en && subidas.length === 1 && !JSON.stringify(subidas[0].o).includes('firebaseStorageDownloadTokens'), 'la selfie se guarda como ruta, sin enlace de descarga', { s1, o: subidas[0] && subidas[0].o });
  r = await L('/usuarios/UpdateTallerUsuarioDocs', U.UpdateTallerUsuarioDocs, 'nuevo', { uid: 'nuevo', zona: 'Baruta', selfieCedula: s1 });
  ok(datos.Usuarios.nuevo.selfieCedula === s1 && datos.Usuarios.nuevo.fotoEquipo && !datos.Usuarios.nuevo.selfie_borrado_pendiente, 'cambiar otro dato (reenviando la ruta guardada) no toca la selfie ni la foto del equipo', datos.Usuarios.nuevo);
  r = await L('/usuarios/UpdateTallerUsuarioDocs', U.UpdateTallerUsuarioDocs, 'nuevo', { uid: 'nuevo', selfieCedula: JPG });
  const s2 = datos.Usuarios.nuevo.selfieCedula;
  ok(s2 !== s1 && esRutaSelfie('nuevo', s2) && datos.Usuarios.nuevo.selfies_por_borrar.includes(s1) && datos.Usuarios.nuevo.selfie_borrado_pendiente === true, 'una selfie nueva tiene nombre propio y la anterior queda para borrar', datos.Usuarios.nuevo);
  datos.Usuarios.nuevo.cedula = 'J-123';
  datos.Usuarios.nuevo.status = 'En espera de documentos';
  r = await L('/usuarios/UpdateTallerUsuarioDocs', U.UpdateTallerUsuarioDocs, 'nuevo', { uid: 'nuevo', zona: 'Baruta' });
  ok(datos.Usuarios.nuevo.status === 'En espera de documentos', 'persona natural con una cédula mal escrita guardada antes: no pasa a revisión', datos.Usuarios.nuevo.status);
  datos.Usuarios.nuevo.identidad_revisada = { resultado: 'Aprobado', cedula: 'V-7654321' };
  r = await L('/usuarios/UpdateTallerUsuarioDocs', U.UpdateTallerUsuarioDocs, 'nuevo', { uid: 'nuevo', cedula: 'V-1111111' });
  ok(r.status === 400 && datos.Usuarios.nuevo.cedula === 'J-123', 'identidad ya verificada: no cambia la cédula desde la app (400)', r);
  r = await L('/usuarios/SaveTallerAll', U.SaveTallerAll, 'nuevo', { uid: 'nuevo', cedula: 'V-1111111' });
  ok(r.status === 400, 'tampoco desde la edición del perfil', r);
  datos.Usuarios.viejo = { typeUser: 'Taller', status: 'En espera de documentos', rifIdFiscal: priv('viejo', 'rifIdFiscal') };
  r = await L('/usuarios/UpdateTallerUsuarioDocs', U.UpdateTallerUsuarioDocs, 'viejo', { uid: 'viejo', rifIdFiscal: priv('viejo', 'rifIdFiscal'), fotoFrenteTaller: pub('viejo', 'f'), fotoInternaTaller: pub('viejo', 'i'), cedula: 'J-30000000' });
  ok(r.status === 201 && datos.Usuarios.viejo.status === 'En espera por aprobación' && datos.Usuarios.viejo.cedula === 'J-30000000', 'app anterior (empresa con local): igual que hoy', datos.Usuarios.viejo);

  console.log('Servicios: modalidad');
  datos = nuevaBase();
  const serv = (t, extra) => ({ uid_taller: t, nombre_servicio: 'Prueba', estatus: false, precio: 10, ...extra });
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'loc', serv('loc', { modalidad: 'domicilio' }));
  let nuevoS = Object.values(datos.Servicios).find((s) => s.nombre_servicio === 'Prueba' && s.uid_taller === 'loc');
  ok(r.status < 300 && nuevoS && nuevoS.modalidad === 'local' && nuevoS.typeService === 'local', 'negocio solo con local: el servicio queda en el local', nuevoS);
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'amb', serv('amb', { modalidad: 'ambos' }));
  nuevoS = Object.values(datos.Servicios).find((s) => s.nombre_servicio === 'Prueba' && s.uid_taller === 'amb');
  ok(r.status < 300 && nuevoS && nuevoS.modalidad === 'ambos' && nuevoS.typeService === 'ambos', 'negocio con ambas: el servicio puede ser ambos (también para el panel)', nuevoS);
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'amb', serv('amb', { modalidad: 'nave' }));
  ok(r.status === 400, 'modalidad no válida: 400', r);
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'amb', serv('amb', { id: 'sAmbPanel', nombre_servicio: 'Aceite y filtro' }));
  ok(r.status < 300 && datos.Servicios.sAmbPanel.typeService === 'domicilio' && !('modalidad' in datos.Servicios.sAmbPanel), 'app anterior que edita un servicio: no le cambia la modalidad', datos.Servicios.sAmbPanel);

  console.log('Servicios: crear con id_intento no duplica (U30)');
  datos = nuevaBase();
  const cuantos = () => Object.values(datos.Servicios || {}).filter((s) => s.nombre_servicio === 'Frenos' && s.uid_taller === 'loc').length;
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'loc', serv('loc', { nombre_servicio: 'Frenos', id_intento: 'serv-intento-1' }));
  ok(r.status === 201 && cuantos() === 1 && !!datos.Servicios['serv_loc_serv-intento-1'] && r.data.service && r.data.service.id === 'serv_loc_serv-intento-1', 'primer guardado: se crea con el id del intento', r);
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'loc', serv('loc', { nombre_servicio: 'Frenos', id_intento: 'serv-intento-1' }));
  ok(r.status === 201 && r.data.repetido === true && cuantos() === 1 && r.data.message === 'Servicio creado exitosamente', 'reintento del mismo intento: responde como creado y no duplica', r);
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'loc', serv('loc', { nombre_servicio: 'Frenos', id_intento: 'serv-intento-2' }));
  ok(r.status === 201 && cuantos() === 2, 'otro intento (otro servicio igual a propósito): se crea', cuantos());
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'loc', serv('loc', { nombre_servicio: 'Frenos', id_intento: '../malo' }));
  ok(r.status === 201, 'intento inválido: responde bien', r);
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'loc', serv('loc', { nombre_servicio: 'Frenos', id_intento: 'con_guion_bajo' }));
  ok(r.status === 201 && !Object.keys(datos.Servicios).some((k) => k.includes('con_guion_bajo')), 'intento con «_»: se ignora (no puede chocar con el prefijo de otro servicio)', Object.keys(datos.Servicios));
  ok(cuantos() === 4 && !Object.keys(datos.Servicios).some((k) => k.includes('malo')), 'intentos inválidos: se ignoran y se crea como antes', Object.keys(datos.Servicios));
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'loc', serv('loc', { nombre_servicio: 'Frenos' }));
  ok(r.status === 201 && cuantos() === 5, 'sin intento (app anterior): como antes', cuantos());

  datos = nuevaBase();
  fallarSubida = 1;
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'loc', serv('loc', { nombre_servicio: 'Frenos', id_intento: 'con-fotos-1', images: ['QUJD', 'REVG'] }));
  ok(r.status >= 500 && cuantos() === 0, 'si falla una foto antes de guardar: no queda servicio a medias', { r, n: cuantos() });
  const borradosAntes = borrados.length;
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'loc', serv('loc', { nombre_servicio: 'Frenos', id_intento: 'con-fotos-1', images: ['QUJD', 'REVG'] }));
  const sf = datos.Servicios['serv_loc_con-fotos-1'] || {};
  ok(r.status === 201 && !r.data.repetido && cuantos() === 1 && Array.isArray(sf.service_image) && sf.service_image.length === 2 && /serv_loc_con-fotos-1_[0-9a-f-]{36}_2\.jpg$/.test(sf.service_image[1]), 'el reintento lo guarda completo, con sus 2 fotos', sf);
  ok(borrados.length === borradosAntes, 'el reintento no borra nada del servicio guardado', borrados);

  datos = nuevaBase();
  borrados = [];
  fallarSubida = 1; saltarSubidas = 1;
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'loc', serv('loc', { nombre_servicio: 'Frenos', id_intento: 'segunda-falla', images: ['QUJD', 'REVG'] }));
  ok(r.status >= 500 && cuantos() === 0 && borrados.length === 1 && /serv_loc_segunda-falla_[0-9a-f-]{36}_1\.jpg$/.test(borrados[0]), 'si falla la segunda foto: no hay servicio y la primera foto ya subida se borra', { r, borrados });

  datos = nuevaBase();
  borrados = [];
  crearYAgotar = true;
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'loc', serv('loc', { nombre_servicio: 'Frenos', id_intento: 'agotado-1', images: ['QUJD', 'REVG'] }));
  const sa = datos.Servicios['serv_loc_agotado-1'] || {};
  ok(r.status === 201 && cuantos() === 1 && sa.service_image && sa.service_image.length === 2 && borrados.length === 0, 'se guardó pero se perdió la confirmación (tiempo agotado): 201 y conserva sus 2 fotos', { r, borrados });
  r = await L('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'loc', serv('loc', { nombre_servicio: 'Frenos', id_intento: 'agotado-1', images: ['QUJD', 'REVG'] }));
  ok(r.status === 201 && r.data.repetido === true && cuantos() === 1 && borrados.length === 0 && datos.Servicios['serv_loc_agotado-1'].service_image.length === 2, 'el reintento responde repetido y no borra las fotos', { r, borrados });
  datos = nuevaBase();
  // Las dos llamadas comparten un solo silencio de la consola (L lo
  // restauraría mal si se solapan).
  const consola = [console.warn, console.error, console.log];
  console.warn = () => {}; console.error = () => {}; console.log = () => {};
  let a1; let a2;
  try {
    [a1, a2] = await Promise.all([
      llamar('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'loc', serv('loc', { nombre_servicio: 'Frenos', id_intento: 'a-la-vez-1', images: ['QUFB', 'QUFC'] })),
      llamar('/usuarios/saveOrUpdateService', U.saveOrUpdateService, 'loc', serv('loc', { nombre_servicio: 'Frenos', id_intento: 'a-la-vez-1', images: ['QkJB', 'QkJC'] })),
    ]);
  } finally {
    [console.warn, console.error, console.log] = consola;
  }
  const sv = datos.Servicios['serv_loc_a-la-vez-1'] || {};
  ok(a1.status === 201 && a2.status === 201 && cuantos() === 1 && [a1, a2].filter((x) => x.data.repetido).length === 1 && sv.service_image && sv.service_image.length === 2, 'dos envíos a la vez: un solo servicio, completo, y uno responde repetido', { a1: a1.data, a2: a2.data, n: cuantos() });
  const prefijos = new Set(sv.service_image.map((u) => u.replace(/_\d+\.jpg$/, '')));
  const borradasGanador = borrados.filter((b) => sv.service_image.some((u) => u.endsWith(b)));
  ok(prefijos.size === 1 && borradasGanador.length === 0 && borrados.filter((b) => b.includes('a-la-vez-1')).length === 2, 'las fotos del servicio son todas de un mismo envío; las del otro se borran y las del guardado no', { fotos: sv.service_image, borrados });

  console.log('Registro de un negocio');
  datos = nuevaBase();
  const reg = (extra) => ({ nombre: 'Negocio', email: `r${cuentas.length + 1}@x.test`, password: 'clave-segura-1', phone: '04140000000', rif: 'V-1', ...extra });
  const enEspera = cuentas.length;
  r = await L('/usuarios/SaveTallerExtended', U.SaveTallerExtended, null, reg({ modalidad: 'flotante' }));
  ok(r.status === 400 && cuentas.length === enEspera, 'datos no válidos: 400 antes de crear la cuenta', r);
  r = await L('/usuarios/SaveTallerExtended', U.SaveTallerExtended, null, reg({ tipo_persona: 'natural', modalidad: 'domicilio', alcance_km: 8, zona: 'Baruta', nombres: 'Ana Ruiz', cedula: 'V-1234567', rifIdFiscal: priv('x', 'rifIdFiscal'), selfieCedula: JPG, fotoEquipo: JPG }));
  let f = datos.Usuarios[`reg${cuentas.length}`] || {};
  ok(r.status < 300 && f.tipo_persona === 'natural' && f.modalidad === 'domicilio' && f.zona === 'Baruta' && f.cedula === 'V-1234567', 'persona natural a domicilio: guarda sus datos', f);
  ok(esRutaSelfie(`reg${cuentas.length}`, f.selfieCedula) && /documents%2Freg\d+%2FfotoEquipo/.test(f.fotoEquipo || '') && f.selfie_subida_en, 'selfie (ruta, sin enlace) y foto del equipo en la carpeta privada, con fecha de subida', [f.selfieCedula, f.fotoEquipo]);
  ok(f.status === 'En espera por aprobación', 'con todo lo de su caso pasa directo a revisión', f.status);
  r = await L('/usuarios/SaveTallerExtended', U.SaveTallerExtended, null, reg({ rifIdFiscal: priv('y', 'rifIdFiscal') }));
  f = datos.Usuarios[`reg${cuentas.length}`] || {};
  ok(r.status < 300 && f.status === 'En espera de documentos' && !('modalidad' in f) && !('tipo_persona' in f), 'app anterior sin fotos del local: espera documentos, como hoy', f);

  console.log('Decisión y borrado de la selfie');
  datos = nuevaBase();
  r = await L('/usuarios/actualizarStatusUsuario', U.actualizarStatusUsuario, 'jefe', { uid: 'nat', nuevoStatus: 'Rechazado', motivoRechazo: 'Selfie borrosa' });
  ok(r.status < 300 && datos.Usuarios.nat.identidad_revisada && datos.Usuarios.nat.identidad_revisada.resultado === 'Rechazado' && datos.Usuarios.nat.identidad_revisada.cedula === 'V-12345678' && datos.Usuarios.nat.identidad_revisada.selfie === selfie('nat'), 'la decisión guarda el resultado, con la cédula y la selfie revisadas', datos.Usuarios.nat.identidad_revisada);
  datos = nuevaBase();
  datos.Usuarios.nat.estado = 'Miranda';
  r = await L('/usuarios/actualizarStatusUsuario', U.actualizarStatusUsuario, 'cert', { uid: 'nat', nuevoStatus: 'Aprobado' });
  ok(r.status < 300 && datos.Usuarios.nat.identidad_revisada && datos.Usuarios.nat.identidad_revisada.selfie === selfie('nat'), 'también cuando decide el certificador', datos.Usuarios.nat.identidad_revisada);
  for (const quien of ['jefe', 'cert']) {
    datos = nuevaBase();
    // Revisó la selfie 1; antes de decidir, el negocio subió la 2.
    datos.Usuarios.nat.selfieCedula = selfie('nat', 2);
    r = await L('/usuarios/actualizarStatusUsuario', U.actualizarStatusUsuario, quien, { uid: 'nat', nuevoStatus: 'Aprobado', selfie_revisada: selfie('nat'), cedula_revisada: 'V-12345678' });
    ok(r.status === 409 && datos.Usuarios.nat.status === 'En espera por aprobación' && !datos.Usuarios.nat.identidad_revisada, `${quien === 'jefe' ? 'administrador' : 'certificador'}: si la selfie cambió mientras la revisaba, 409 y no se decide`, r);
    datos.Usuarios.nat.selfieCedula = selfie('nat');
    datos.Usuarios.nat.cedula = 'V-99999999';
    r = await L('/usuarios/actualizarStatusUsuario', U.actualizarStatusUsuario, quien, { uid: 'nat', nuevoStatus: 'Aprobado', selfie_revisada: selfie('nat'), cedula_revisada: 'V-12345678' });
    ok(r.status === 409 && datos.Usuarios.nat.status === 'En espera por aprobación', 'lo mismo si cambió la cédula', r);
    datos.Usuarios.nat.cedula = 'V-12345678';
    r = await L('/usuarios/actualizarStatusUsuario', U.actualizarStatusUsuario, quien, { uid: 'nat', nuevoStatus: 'Aprobado', selfie_revisada: selfie('nat'), cedula_revisada: 'V-12345678' });
    ok(r.status < 300 && datos.Usuarios.nat.status === 'Aprobado' && datos.Usuarios.nat.identidad_revisada.selfie === selfie('nat'), 'sin cambios: decide y guarda lo revisado', datos.Usuarios.nat.identidad_revisada);
  }
  datos = nuevaBase();
  const hace = (d) => new Date(Date.now() - d * DIA);
  Object.assign(datos.Usuarios.nat, { identidad_revisada: { resultado: 'Aprobado', fecha: hace(31), cedula: 'V-12345678', selfie: selfie('nat') } });
  Object.assign(datos.Usuarios.natLejos, { selfie_subida_en: hace(10), identidad_revisada: { resultado: 'Rechazado', fecha: hace(60), selfie: selfie('natLejos', 0) } });
  datos.Usuarios.aband = { typeUser: 'Taller', selfieCedula: selfie('aband'), selfie_subida_en: hace(95) };
  // Reemplazada a mitad de una pasada: la actual nunca se borra.
  datos.Usuarios.resub = { typeUser: 'Taller', selfieCedula: selfie('resub', 2), selfies_por_borrar: [selfie('resub', 1), selfie('resub', 2), 'documents/otro/selfieCedula-9.jpg'], selfie_borrado_pendiente: true };
  borrados = [];
  const res1 = await borrarSelfiesVencidas();
  ok(!('selfieCedula' in datos.Usuarios.nat) && datos.Usuarios.nat.identidad_revisada.resultado === 'Aprobado' && datos.Usuarios.nat.selfie_borrada_en && !('selfie_por_borrar' in datos.Usuarios.nat), 'decidida hace 31 días: se borra y se conserva el resultado', datos.Usuarios.nat);
  ok(!('selfieCedula' in datos.Usuarios.aband), 'abandonada hace 95 días: se borra');
  ok(datos.Usuarios.natLejos.selfieCedula, 'subida hace 10 días, después de una decisión de hace 60 sobre otra selfie: se conserva');
  ok(borrados.sort().join() === [selfie('aband'), selfie('nat'), selfie('resub', 1)].sort().join(), 'se borran justo esos archivos: nunca la selfie actual ni una de otra carpeta', borrados);
  ok(datos.Usuarios.resub.selfieCedula === selfie('resub', 2) && !('selfies_por_borrar' in datos.Usuarios.resub) && !('selfie_borrado_pendiente' in datos.Usuarios.resub), 'la selfie actual sigue y la lista queda limpia', datos.Usuarios.resub);
  ok(res1.marcadas === 2 && res1.fallidas === 0, 'resumen', res1);
  borrados = [];
  const res2 = await borrarSelfiesVencidas();
  ok(res2.marcadas === 0 && borrados.length === 0, 'una segunda pasada no hace nada más', res2);
  ok(N.faltantesParaRevision(datos.Usuarios.nat).length === 0, 'y la ficha aprobada sigue completa sin la selfie', N.faltantesParaRevision(datos.Usuarios.nat));

  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
