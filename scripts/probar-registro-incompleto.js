// Prueba local del aviso de registro incompleto, con Firestore simulado y un
// webhook en este mismo equipo. Uso: node scripts/probar-registro-incompleto.js
const http = require('http');
const path = require('path');

// ── Firestore en memoria (solo lo que usa el servicio) ──────────────────────
const colecciones = new Map();
const deColeccion = (n) => { if (!colecciones.has(n)) colecciones.set(n, new Map()); return colecciones.get(n); };
const store = deColeccion('RegistrosIncompletos');
const usuarios = deColeccion('Usuarios');
const hacerColeccion = (store) => {
const snapDoc = (id) => ({ id, exists: store.has(id), data: () => store.get(id), ref: refDoc(id) });
const refDoc = (id) => ({
  id,
  get: async () => snapDoc(id),
  set: async (v, o) => store.set(id, o && o.merge ? { ...(store.get(id) || {}), ...v } : v),
  delete: async () => store.delete(id),
});
const consulta = (filtros = [], lim = Infinity) => ({
  where: (c, op, v) => consulta([...filtros, [c, op, v]], lim),
  limit: (n) => consulta(filtros, n),
  get: async () => {
    const docs = [...store.keys()]
      .filter((id) => filtros.every(([c, op, v]) => {
        const x = store.get(id)[c];
        return op === '==' ? x === v : op === '<=' ? x <= v : op === 'in' ? v.includes(x) : false;
      }))
      .slice(0, lim)
      .map(snapDoc);
    return { docs, size: docs.length, forEach: (f) => docs.forEach(f) };
  },
});
return { doc: refDoc, ...consulta() };
};
const db = { collection: (n) => hacerColeccion(deColeccion(n)) };
require.cache[path.resolve(__dirname, '../src/firebase.js')] = { id: 'firebase', filename: 'firebase', loaded: true, exports: { db } };

const R = require('../src/services/registroIncompleto');
const res = () => ({ code: 0, body: null, status(c) { this.code = c; return this; }, send(b) { this.body = b; return this; } });
const ok = (cond, texto) => { console.log(`${cond ? '✔' : '✘ FALLO'}  ${texto}`); if (!cond) process.exitCode = 1; };

(async () => {
  const recibidos = [];
  const server = http.createServer((req, rs) => {
    let cuerpo = '';
    req.on('data', (c) => (cuerpo += c));
    req.on('end', () => { recibidos.push({ auth: req.headers.authorization, body: JSON.parse(cuerpo) }); rs.writeHead(200); rs.end('ok'); });
  });
  await new Promise((r) => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/hook`;

  let r = res();
  await R.guardarProgreso({ body: { borradorId: 'corto', paso: 2, whatsapp: '+584145089640' } }, r);
  ok(r.code === 400, 'rechaza un identificador inválido');

  r = res();
  await R.guardarProgreso({ body: { borradorId: 'borrador-sin-telefono-1', paso: 1, responsable: 'Ana' } }, r);
  ok(r.body.guardado === false && store.size === 0, 'sin número de WhatsApp no guarda nada');

  r = res();
  await R.guardarProgreso({ body: { borradorId: 'borrador-taller-0001', paso: 2, responsable: 'Luis Pérez', nombre: 'Tallerss', email: 'Taller2025@Gmail.com', phone: '+58 414 508 9640', whatsapp: '', faltantes: ['Documento: RIF', 'Dirección', 'Documento: Frente del taller'] } }, r);
  const d = store.get('borrador-taller-0001');
  ok(r.body.guardado && d.whatsapp === '+584145089640' && d.email === 'taller2025@gmail.com' && d.avisado === false, 'guarda el avance con WhatsApp y correo normalizados');

  process.env.REGISTRO_INCOMPLETO_ACTIVO = '0';
  let s = await R.revisarRegistrosIncompletos();
  ok(s.activo === false && recibidos.length === 0, 'con REGISTRO_INCOMPLETO_ACTIVO=0 no envía nada');
  delete process.env.REGISTRO_INCOMPLETO_ACTIVO;

  process.env.REGISTRO_INCOMPLETO_WEBHOOK_URL = url;
  process.env.REGISTRO_INCOMPLETO_TOKEN = 'secreto-de-prueba';
  s = await R.revisarRegistrosIncompletos();
  ok(s.avisados === 0 && recibidos.length === 0, 'no avisa si aún no pasó el tiempo de espera');

  store.get('borrador-taller-0001').actualizadoEn = new Date(Date.now() - 61 * 60000);
  s = await R.revisarRegistrosIncompletos();
  const a = recibidos[0];
  ok(s.avisados === 1 && recibidos.length === 1, 'avisa cuando pasan 60 minutos sin actividad');
  ok(a && a.body.telefono === '+584145089640' && a.body.campos_faltantes.length === 3 && a.body.paso_actual === 2 && a.body.nombre_negocio === 'Tallerss', 'el aviso lleva el formato de iaolivia: telefono, campos_faltantes, paso_actual');
  ok(JSON.stringify(a.body.campos_faltantes) === JSON.stringify(['foto_rif', 'direccion', 'foto_externa']), 'traduce lo que falta a los códigos del webhook');
  ok(JSON.stringify(R.camposParaWebhook(['Horario de atención', 'Teléfono'])) === JSON.stringify(['terminar y enviar el registro']), 'si no falta nada que recordar, no envía la lista vacía');
  ok(JSON.stringify(R.camposParaWebhook(['Número de RIF', 'Documento: Interior del taller', 'Servicios que ofrece'])) === JSON.stringify(['el número de RIF', 'foto_interna', 'servicios']), 'campos sin código viajan como frase legible');
  ok(a && a.auth === 'Bearer secreto-de-prueba', 'el aviso lleva el token de autorización');

  s = await R.revisarRegistrosIncompletos();
  ok(s.avisados === 0 && recibidos.length === 1, 'no repite el aviso del mismo borrador');

  await R.guardarProgreso({ body: { borradorId: 'borrador-taller-0002', paso: 3, phone: '+584241112233', email: 'otro@correo.com' } }, res());
  await R.marcarCompletado({ email: 'otro@correo.com', phone: '' });
  ok(!store.has('borrador-taller-0002'), 'al completar el registro se retira el borrador');

  await R.guardarProgreso({ body: { borradorId: 'borrador-taller-0003', paso: 1, phone: '+584249998877' } }, res());
  store.get('borrador-taller-0003').actualizadoEn = new Date(Date.now() - 31 * 86400000);
  s = await R.revisarRegistrosIncompletos();
  ok(s.borrados === 1 && !store.has('borrador-taller-0003'), 'borra los borradores de más de 30 días');

  process.env.REGISTRO_INCOMPLETO_WEBHOOK_URL = 'http://127.0.0.1:9/caido';
  await R.guardarProgreso({ body: { borradorId: 'borrador-taller-0004', paso: 1, phone: '+584240001122' } }, res());
  store.get('borrador-taller-0004').actualizadoEn = new Date(Date.now() - 90 * 60000);
  s = await R.revisarRegistrosIncompletos();
  ok(s.fallidos === 1 && store.get('borrador-taller-0004').avisado === false && store.get('borrador-taller-0004').intentos === 1, 'si el webhook falla, queda pendiente y cuenta el intento');

  // Quien empezó el registro de taller y terminó como conductor sale de la lista.
  process.env.REGISTRO_INCOMPLETO_WEBHOOK_URL = url;
  store.clear();
  usuarios.set('u-correo', { email: 'conductor@correo.com', phone: '+584121234567', typeUser: 'Cliente' });
  usuarios.set('u-telefono', { email: 'otro@x.com', phone: '04146602781', typeUser: 'Cliente' });
  await R.guardarProgreso({ body: { borradorId: 'borrador-taller-0005', paso: 2, email: 'Conductor@Correo.com', phone: '+584125550000' } }, res());
  await R.guardarProgreso({ body: { borradorId: 'borrador-taller-0006', paso: 2, phone: '+58 414 660 2781' } }, res());
  await R.guardarProgreso({ body: { borradorId: 'borrador-taller-0007', paso: 2, phone: '+584247770000' } }, res());
  ['borrador-taller-0005', 'borrador-taller-0006', 'borrador-taller-0007'].forEach((id) => { store.get(id).actualizadoEn = new Date(Date.now() - 90 * 60000); });
  const antes = recibidos.length;
  s = await R.revisarRegistrosIncompletos();
  ok(s.yaRegistrados === 2 && !store.has('borrador-taller-0005') && !store.has('borrador-taller-0006'), 'borra los borradores de quien ya tiene cuenta (por correo o por teléfono)');
  ok(store.has('borrador-taller-0007') && s.avisados === 1 && recibidos.length === antes + 1 && recibidos[recibidos.length - 1].body.telefono === '+584247770000', 'solo avisa a quien de verdad no terminó');
  ok(R.variantesTelefono('+58 414 660 2781').includes('04146602781') && R.variantesTelefono('0414-6602781').includes('+584146602781'), 'reconoce el mismo teléfono escrito de distintas formas');
  ok(!R.variantesTelefono('+1 305 414 6602781').includes('04146602781') && !R.variantesTelefono('+13054146602').some((t) => t.endsWith('4146602') && t.length === 11 && t.startsWith('0')), 'un número extranjero no se confunde con uno venezolano');

  // Más de 200 borradores: el que ya tiene cuenta también se encuentra al final.
  store.clear();
  for (let i = 0; i < 230; i += 1) {
    await R.guardarProgreso({ body: { borradorId: `borrador-lote-${String(i).padStart(4, '0')}`, paso: 1, phone: `+58424${String(1000000 + i)}` } }, res());
  }
  usuarios.set('u-ultimo', { email: 'x@y.com', phone: '04241000229', typeUser: 'Cliente' });
  delete process.env.REGISTRO_INCOMPLETO_WEBHOOK_URL;
  s = await R.revisarRegistrosIncompletos();
  ok(s.yaRegistrados === 1 && !store.has('borrador-lote-0229') && store.size === 229, 'revisa todos los borradores, no solo los primeros 200');

  // Alta como conductor con el teléfono en otro formato: se borra al momento.
  store.clear();
  await R.guardarProgreso({ body: { borradorId: 'borrador-taller-0008', paso: 2, whatsapp: '+58 414 660 2781' } }, res());
  await R.marcarCompletado({ email: 'nadie@correo.com', phone: '04146602781' });
  ok(!store.has('borrador-taller-0008'), 'al registrarse como conductor se borra su borrador aunque el teléfono venga en otro formato');
  await R.guardarProgreso({ body: { borradorId: 'borrador-taller-0009', paso: 2, phone: '+584240009999' } }, res());
  await R.marcarCompletado({ email: '', phone: '+13055550000' });
  ok(store.has('borrador-taller-0009'), 'otro número no borra borradores ajenos');

  console.log('\nEjemplo del aviso que recibe el webhook:\n' + JSON.stringify(a.body, null, 2));
  server.close();
})();
