// Privacidad del conductor (decisión del 10 dic 2026): un taller ve las
// solicitudes abiertas sin teléfono, con el nombre de pila y la zona
// (coordenadas a 2 decimales); al aceptar su propuesta, la ubicación exacta.
// El personal ve todo. Base en memoria, sin tocar nada real.
//   node scripts/probar-privacidad-solicitud.js
const path = require('path');

const datos = {
  Solicitudes: {
    s1: { status: 'En espera por aprobación', uid_usuario: 'ana', nombre_usuario: 'Ana María Pérez', phone_usuario: '04141234567', latitude: 10.491234, longitude: -66.879876, categoriaId: 'frenos', uid_taller: '' },
    s2: { status: 'Aceptada', uid_usuario: 'ana', nombre_usuario: 'Ana María Pérez', phone_usuario: '04141234567', latitude: 10.5, longitude: -66.9, categoriaId: 'frenos', uid_taller: 't1' },
  },
  Propuestas: {
    p1: { uid_solicitud: 's2', uid_taller: 't1', status: 'Aceptada', nombre_usuario: 'Ana María Pérez', phone_usuario: '04141234567', latitude: 10.51, longitude: -66.91 },
    p2: { uid_solicitud: 's9', uid_taller: 't1', status: 'Cotizado', nombre_usuario: 'Ana María Pérez', phone_usuario: '04141234567', latitude: 10.491234, longitude: -66.879876 },
  },
  Servicios: { sv1: { uid_taller: 't1', estatus: true, uid_categoria: 'frenos' } },
};
const campo = (o, r) => r.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
const cumple = (d, [c, op, v]) => (op === 'in' ? v.includes(campo(d, c)) : campo(d, c) === v);
const consulta = (n, f = []) => ({
  where: (c, op, v) => consulta(n, [...f, [c, op, v]]),
  get: async () => {
    const docs = Object.entries(datos[n] || {})
      .filter(([id, d]) => f.every((x) => (x[0] === '__id__' ? true : cumple(d, x))))
      .map(([id, d]) => ({ id, data: () => d }));
    return { empty: docs.length === 0, size: docs.length, docs, forEach: (fn) => docs.forEach(fn) };
  },
});
const leer = (n, id) => ({ id, exists: !!(datos[n] || {})[id], data: () => (datos[n] || {})[id] });
const db = {
  collection: (n) => ({ ...consulta(n), doc: (id) => ({ _n: n, id, get: async () => leer(n, id) }) }),
  getAll: async (...refs) => refs.map((r) => leer(r._n, r.id)),
};
require.cache[path.resolve(__dirname, '../src/firebase.js')] = { exports: { admin: { firestore: { Timestamp: { now: () => ({}) } } }, db, bucket: {} }, loaded: true, id: 'f' };

const U = require('../src/services/usuarios.services');
const P = require('../src/services/privacidadSolicitud');

const llamar = (fn, req) => new Promise((resolve) => {
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, send(d) { resolve({ status: this.statusCode, d }); }, json(d) { resolve({ status: this.statusCode, d }); } };
  fn(req, res);
});
let fallos = 0;
const ok = (c, m, x) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) { fallos += 1; console.log('   ', JSON.stringify(x)); } };

(async () => {
  console.log('Funciones');
  ok(P.redondearCoord(10.491234) === 10.49 && P.redondearCoord('') === '' && P.redondearCoord('x') === 'x' && P.redondearCoord(null) === null, 'redondeo a 2 decimales');
  const v = P.vistaParaTaller({ nombre_usuario: '  José  Luis ', phone_usuario: '1', telefono: '2', email_usuario: 'a@b', latitude: '10.4999', longitude: -66.8701 });
  ok(v.nombre_usuario === 'José' && !('phone_usuario' in v) && !('telefono' in v) && !('email_usuario' in v) && v.latitude === 10.5 && v.longitude === -66.87 && v.ubicacion_aproximada === true, 'vista del taller: nombre de pila, sin contacto, zona', v);
  const b = P.limpiarCuerpoPropuesta({ phone_usuario: '1', latitude: 10.491234, ubicacion_aproximada: true, precio_estimado: '20' });
  ok(!('phone_usuario' in b) && b.latitude === 10.49 && !('ubicacion_aproximada' in b) && b.precio_estimado === '20', 'cuerpo del presupuesto sin contacto ni punto exacto', b);
  ok(P.estaAceptada('Aceptada') && P.estaAceptada(' aceptado ') && !P.estaAceptada('Cotizado'), 'propuesta aceptada');

  console.log('Lista de solicitudes abiertas');
  let r = await llamar(U.getSolicitudesByUsuarioAndStatus, { body: { status: 'En espera por aprobación', uid_taller: 't1' }, sesion: { uid: 't1', rol: 'Taller' } });
  const s1 = (r.d || []).find((s) => s.id === 's1') || {};
  ok(r.status === 200 && s1.nombre_usuario === 'Ana' && !('phone_usuario' in s1) && s1.latitude === 10.49 && s1.longitude === -66.88 && s1.ubicacion_aproximada === true, 'un taller ve nombre de pila, sin teléfono y la zona', r);
  r = await llamar(U.getSolicitudesByUsuarioAndStatus, { body: { status: 'En espera por aprobación' }, sesion: { uid: 'jefe', rol: 'Admin' } });
  const s1s = (r.d || []).find((s) => s.id === 's1') || {};
  ok(s1s.phone_usuario === '04141234567' && s1s.latitude === 10.491234 && !s1s.ubicacion_aproximada, 'el personal ve todo', s1s);

  console.log('Presupuestos del taller');
  r = await llamar(U.getPropuestasByStatus, { body: { status: 'Aceptada', uid_taller: 't1' }, sesion: { uid: 't1', rol: 'Taller' } });
  const p1 = (r.d || [])[0] || {};
  ok(r.status === 200 && p1.latitude === 10.5 && p1.longitude === -66.9 && p1.nombre_usuario === 'Ana María Pérez' && p1.ubicacion_aproximada === false, 'aceptada: ubicación exacta de la solicitud y nombre completo', p1);
  r = await llamar(U.getPropuestasByStatus, { body: { status: 'Cotizado', uid_taller: 't1' }, sesion: { uid: 't1', rol: 'Taller' } });
  const p2 = (r.d || [])[0] || {};
  ok(p2.latitude === 10.49 && p2.nombre_usuario === 'Ana' && p2.ubicacion_aproximada === true && !('phone_usuario' in p2), 'cotizada sin aceptar: como en la lista abierta', p2);

  ok(P.adjudicadaA({ uid_taller: 't1', status: 'Inspección aceptada' }, 't1') && !P.adjudicadaA({ uid_taller: 't1', status: 'En espera por aprobación' }, 't1') && !P.adjudicadaA({ uid_taller: 't2', status: 'Aceptada' }, 't1') && !P.adjudicadaA({ uid_taller: 't1', status: 'No aceptada' }, 't1'), 'adjudicada solo si la solicitud lo dice y es de este taller');
  ok(p1.phone_usuario === '04141234567', 'aceptada: el taller adjudicado ve el teléfono (decisión: «al aceptar, ve todo»)', p1);

  console.log('Propuesta marcada «Aceptada» sin que la solicitud lo esté');
  datos.Propuestas.p3 = { uid_solicitud: 's1', uid_taller: 't1', status: 'Aceptada', latitude: 1, longitude: 1 };
  r = await llamar(U.getPropuestasByStatus, { body: { status: 'Aceptada', uid_taller: 't1' }, sesion: { uid: 't1', rol: 'Taller' } });
  const p3 = (r.d || []).find((x) => x.id === 'p3') || {};
  ok(p3.ubicacion_aproximada === true && !('phone_usuario' in p3), 'no revela nada (doble candado)', p3);
  delete datos.Propuestas.p3;

  console.log('Solicitud por id');
  datos.Solicitudes.s3 = { status: 'En espera por aprobación', uid_usuario: 'ana', nombre_usuario: 'Ana María Pérez', phone_usuario: '04141234567', latitude: 10.491234, longitude: -66.879876, uid_taller: 't1' };
  r = await llamar(U.getSolicitudByServicioUid, { body: { uid_servicio: 's3' }, sesion: { uid: 't1', rol: 'Taller' } });
  ok(r.d && r.d.latitude === 10.49 && !('phone_usuario' in r.d) && r.d.ubicacion_aproximada === true, 'dirigida a mi taller, sin aceptar: solo la zona', r.d);
  r = await llamar(U.getSolicitudByServicioUid, { body: { uid_servicio: 's2' }, sesion: { uid: 't1', rol: 'Taller' } });
  ok(r.d && r.d.latitude === 10.5 && r.d.phone_usuario === '04141234567' && r.d.ubicacion_aproximada === false, 'adjudicada a mi taller: todo', r.d);
  r = await llamar(U.getSolicitudByServicioUid, { body: { uid_servicio: 's3' }, sesion: { uid: 'ana', rol: 'Cliente' } });
  ok(r.d && r.d.latitude === 10.491234 && r.d.phone_usuario === '04141234567' && !('ubicacion_aproximada' in r.d), 'el conductor ve su solicitud completa', r.d);

  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
