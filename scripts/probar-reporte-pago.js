// Reporte de pago sin duplicados (U6): con `id_intento`, repetir el mismo
// reporte nunca crea otro, ni pasados 2 minutos ni si ya no está «Por
// Aprobar»; dos pagos distintos del mismo plan sí se guardan los dos. Sin
// intento (app antigua), la regla de antes. Base en memoria: no toca nada real.
//   node scripts/probar-reporte-pago.js
const path = require('path');

let datos;
let sec = 0;
let subidas = 0;
let fallarLectura = false;
let fallarLote = false;
let aplicarYFallar = false;
let borrados = [];
const reiniciar = () => {
  datos = {
    Usuarios: { t1: { typeUser: 'Taller', status: 'Aprobado', nombre: 'Taller Uno' } },
    Servicios: { s1: { uid_taller: 't1', estatus: true } },
    Subscripciones: {},
  };
  subidas = 0;
  fallarLectura = false;
  fallarLote = false;
  aplicarYFallar = false;
  borrados = [];
};
const campo = (o, r) => r.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
const consulta = (n, f = []) => ({
  where: (c, op, v) => consulta(n, [...f, [c, op, v]]),
  get: async () => {
    const docs = Object.entries(datos[n] || {})
      .filter(([, d]) => f.every(([c, , v]) => campo(d, c) === v))
      .map(([id, d]) => ({ id, exists: true, ref: refDe(n, id), data: () => d }));
    return { empty: docs.length === 0, size: docs.length, docs, forEach: (fn) => docs.forEach(fn) };
  },
});
const poner = (n, id, c) => { datos[n] = { ...(datos[n] || {}), [id]: { ...((datos[n] || {})[id] || {}), ...c } }; };
const refDe = (n, id) => ({
  id,
  get: async () => {
    if (fallarLectura && n === 'Subscripciones') throw new Error('fallo simulado');
    return { id, exists: !!(datos[n] || {})[id], data: () => (datos[n] || {})[id] };
  },
  create: async (c) => {
    if ((datos[n] || {})[id]) { const e = new Error('6 ALREADY_EXISTS: Document already exists'); e.code = 6; throw e; }
    poner(n, id, c);
  },
  update: async (c) => poner(n, id, c),
  set: async (c) => poner(n, id, c),
});
const db = {
  collection: (n) => ({
    ...consulta(n),
    doc: (id) => refDe(n, id),
    add: async (c) => { sec += 1; const id = `auto${sec}`; poner(n, id, c); return refDe(n, id); },
  }),
  // Lote todo o nada: si un create choca o falla algo, no se escribe nada.
  batch: () => {
    const ops = [];
    return {
      create: (r, c) => ops.push({ tipo: 'create', r, c }),
      update: (r, c) => ops.push({ tipo: 'update', r, c }),
      commit: async () => {
        await new Promise((ok) => setImmediate(ok));
        if (fallarLote) throw new Error('fallo simulado del lote');
        for (const o of ops) {
          if (o.tipo === 'create' && (await o.r.get()).exists) { const e = new Error('6 ALREADY_EXISTS: Document already exists'); e.code = 6; throw e; }
        }
        for (const o of ops) await (o.tipo === 'create' ? o.r.create(o.c) : o.r.update(o.c));
        // Se aplicó, pero el cliente reintenta y recibe «ya existe».
        if (aplicarYFallar) { const e = new Error('6 ALREADY_EXISTS: Document already exists'); e.code = 6; throw e; }
      },
    };
  },
};
let reloj = Date.now();
const ts = (ms) => ({ toMillis: () => ms, toDate: () => new Date(ms) });
const admin = { firestore: { Timestamp: { now: () => ts(reloj), fromMillis: (ms) => ts(ms) }, FieldValue: { delete: () => undefined } }, messaging: () => ({ send: async () => 'ok' }), auth: () => ({}) };
require.cache[path.resolve(__dirname, '../src/firebase.js')] = { exports: { admin, db, bucket: { name: 'x', file: (ruta) => ({ save: async () => {}, delete: async () => { borrados.push(ruta); } }) } }, loaded: true, id: 'f' };
require.cache[path.resolve(__dirname, '../src/services/archivosPrivados.js')] = { exports: { subirArchivoPrivado: async (ruta) => { subidas += 1; return `privado/${ruta}`; }, esRutaSensible: () => false }, loaded: true, id: 'ap' };
require.cache[path.resolve(__dirname, '../src/services/tasaBcv.js')] = { exports: { fotoParaPago: async () => ({ total: 11.6 }) }, loaded: true, id: 'tb' };
require.cache[require.resolve('firebase/auth')] = { exports: { getAuth: () => ({}), signInWithEmailAndPassword: async () => ({}) }, loaded: true, id: 'fa' };
const fa = require('firebase-admin');
Object.defineProperty(fa, 'firestore', { value: Object.assign(() => db, admin.firestore), configurable: true });
Object.defineProperty(fa, 'messaging', { value: admin.messaging, configurable: true });

const U = require('../src/services/usuarios.services');
const { intentoDe, idDocumento, yaExiste, huellaDe } = require('../src/services/reportePago');

let fallos = 0;
const ok = (c, m, x) => { process.stdout.write(`${c ? '✔' : '✘'} ${m}\n`); if (!c) { fallos += 1; process.stdout.write(`    ${JSON.stringify(x).slice(0, 600)}\n`); } };
const reportar = async (extra) => {
  let status = 0; let cuerpo;
  const res = { status: (s) => { status = s; return res; }, send: (b) => { cuerpo = b; return res; }, json: (b) => { cuerpo = b; return res; } };
  await U.ReportarPagoData({ body: { uid: 't1', nombre: 'Plan Bronce', paymentMethod: 'Efectivo', amount: 10, vigencia: '30', cant_services: 3, montoPago: '11.60', telefono: '0414', base64: 'QUJD', ...extra } }, res);
  return { status, cuerpo };
};
const pagos = () => Object.values(datos.Subscripciones);

(async () => {
  const g = [console.log, console.error];
  console.log = console.error = () => {};
  process.stdout.write('Formato del intento\n');
  ok(intentoDe('abc12345') === 'abc12345' && intentoDe('a'.repeat(64)) && !intentoDe('corto') && !intentoDe('a'.repeat(65)) && !intentoDe('../../x123') && !intentoDe(12345678) && !intentoDe(undefined), 'solo letras, números, - y _, de 8 a 64');
  ok(idDocumento('t1', 'abc12345') === 'pago_t1_abc12345', 'id del documento por taller e intento');
  ok(huellaDe({ cod_ref: ' R1 ', montoPago: '10' }) === huellaDe({ cod_ref: 'R1', montoPago: '10' }) && huellaDe({ cod_ref: 'R1' }) !== huellaDe({ cod_ref: 'R2' }) && huellaDe({ base64: 'A' }) !== huellaDe({ base64: 'B' }), 'huella: igual con los mismos datos, distinta si cambia referencia o comprobante');
  ok(yaExiste({ code: 6 }) && yaExiste({ message: 'Document already exists' }) && !yaExiste(new Error('otro')) && !yaExiste(null), 'reconoce «ya existe»');

  process.stdout.write('Con intento (app 1.4.16)\n');
  reiniciar();
  let x = await reportar({ id_intento: 'intento-uno-1' });
  ok(x.status === 201 && !x.cuerpo.repetido && pagos().length === 1, 'primer envío: 201 y un pago', x);
  ok(!!datos.Subscripciones['pago_t1_intento-uno-1'] && datos.Subscripciones['pago_t1_intento-uno-1'].id_intento === 'intento-uno-1' && subidas === 1, 'se guarda con el id del intento y sube el comprobante una vez');
  ok(datos.Usuarios.t1.subscripcion_actual && datos.Usuarios.t1.subscripcion_actual.id_intento === 'intento-uno-1' && datos.Servicios.s1.estatus === false, 'en el mismo lote: plan actual del taller y servicios apagados, como antes', datos);
  x = await reportar({ id_intento: 'intento-uno-1', montoPago: '99.00' });
  ok(x.status === 409 && x.cuerpo.distinto === true && pagos().length === 1 && datos.Subscripciones['pago_t1_intento-uno-1'].comprobante_pago.monto === '11.60' && subidas === 1, 'mismo intento con otro monto: 409, se conserva el original y no se sube nada', x);
  reloj += 10 * 60 * 1000;
  x = await reportar({ id_intento: 'intento-uno-1' });
  ok(x.status === 201 && x.cuerpo.repetido === true && pagos().length === 1 && subidas === 1, 'reenvío del mismo intento 10 minutos después: 201 repetido, sin otro pago ni otra subida', { x, n: pagos().length, subidas });
  datos.Subscripciones['pago_t1_intento-uno-1'].status = 'Aprobado';
  x = await reportar({ id_intento: 'intento-uno-1' });
  ok(x.status === 201 && x.cuerpo.repetido === true && pagos().length === 1, 'aunque ya esté aprobado, el mismo intento no crea otro', x);
  x = await reportar({ id_intento: 'intento-dos-2' });
  ok(x.status === 201 && !x.cuerpo.repetido && pagos().length === 2, 'otro pago del mismo plan y método al instante, con otro intento: se guarda', { x, n: pagos().length });

  process.stdout.write('Dos envíos del mismo intento a la vez\n');
  reiniciar();
  const [a, b] = await Promise.all([reportar({ id_intento: 'carrera-123' }), reportar({ id_intento: 'carrera-123' })]);
  ok(pagos().length === 1 && a.status === 201 && b.status === 201 && [a, b].filter((r) => r.cuerpo.repetido).length === 1, 'queda un solo pago y uno de los dos responde repetido', { a, b, n: pagos().length });
  const guardado = pagos()[0].comprobante_pago.comprobante;
  ok(subidas === 2 && borrados.length === 1 && borrados[0].includes('carrera-123') && guardado !== `privado/${borrados[0]}`, 'el comprobante del que perdió se borra y no es el que quedó asociado', { subidas, borrados, guardado });

  process.stdout.write('Si falla el guardado a mitad\n');
  reiniciar();
  fallarLote = true;
  x = await reportar({ id_intento: 'lote-falla-1' });
  ok(x.status === 500 && pagos().length === 0 && !datos.Usuarios.t1.subscripcion_actual && datos.Servicios.s1.estatus === true, 'no queda nada a medias: ni pago, ni plan, ni servicios apagados', { x, datos });
  fallarLote = false;
  x = await reportar({ id_intento: 'lote-falla-1' });
  ok(x.status === 201 && !x.cuerpo.repetido && pagos().length === 1 && datos.Servicios.s1.estatus === false, 'el reintento del mismo intento lo guarda completo', x);

  process.stdout.write('Si el lote se aplica pero se pierde su confirmación\n');
  reiniciar();
  aplicarYFallar = true;
  x = await reportar({ id_intento: 'aplicado-123' });
  const p0 = pagos()[0] || {};
  ok(x.status === 201 && x.cuerpo.repetido === true && pagos().length === 1 && borrados.length === 0 && String(p0.comprobante_pago && p0.comprobante_pago.comprobante).includes('aplicado-123'), 'responde como guardado y NO borra el comprobante, que es el del pago', { x, borrados, p0 });

  process.stdout.write('Si no se puede revisar el intento\n');
  reiniciar();
  fallarLectura = true;
  x = await reportar({ id_intento: 'falla-lectura' });
  ok(x.status === 503 && pagos().length === 0 && subidas === 0, '503 y no se guarda ni se sube nada', x);

  process.stdout.write('Sin intento (app anterior): como antes\n');
  reiniciar();
  x = await reportar({ cod_ref: 'REF1', paymentMethod: 'Zelle' });
  ok(x.status === 201 && pagos().length === 1, 'primer reporte: se guarda', x);
  x = await reportar({ cod_ref: 'REF1', paymentMethod: 'Zelle' });
  ok(x.status === 201 && x.cuerpo.repetido === true && pagos().length === 1, 'misma referencia por aprobar: repetido', x);
  x = await reportar({ id_intento: 'malo!', cod_ref: 'REF1', paymentMethod: 'Zelle' });
  ok(x.cuerpo.repetido === true && pagos().length === 1, 'un intento con formato inválido se ignora y aplica la regla de antes', x);
  reiniciar();
  await reportar({});
  x = await reportar({});
  ok(x.cuerpo.repetido === true && pagos().length === 1, 'efectivo igual en menos de 2 minutos: repetido', x);

  console.log = g[0]; console.error = g[1];
  process.stdout.write(fallos ? `\n${fallos} fallo(s)\n` : '\nTodo bien\n');
  process.exit(fallos ? 1 : 0);
})();
