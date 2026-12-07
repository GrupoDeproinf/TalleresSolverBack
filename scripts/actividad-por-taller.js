// Actividad por taller — SOLO LECTURA (revisado con Codex).
//
// Responde: ¿cuánta demanda real ha recibido cada taller aprobado? Sirve para
// elegir a qué talleres ofrecer un piloto de pago y a cuáles alargar la prueba.
// Solo hace lecturas (.get()). No escribe, no borra y no envía avisos.
// No muestra correos, teléfonos ni datos de conductores: solo conteos, el
// nombre del negocio y su uid.
//
//   cd /var/www/html/TalleresSolverBack && node scripts/actividad-por-taller.js
//   (opcional) node scripts/actividad-por-taller.js --csv > actividad.csv
//
// Cómo leerlo:
// - Una vista o un contacto es un toque en la app, no un trabajo hecho. Pueden
//   incluir pruebas del equipo o al propio taller mirando su ficha.
// - "conTaller" son solicitudes con taller asignado: las directas y también
//   las abiertas que ya aceptaron a ese taller. No sumarla con "aceptadas".
// - Las solicitudes abiertas no guardan a qué talleres se avisó; las
//   propuestas enviadas miden la respuesta del taller, no su exposición.
const { admin, db } = require('../src/firebase');

const DIA = 24 * 60 * 60 * 1000;
const AHORA = Date.now();
const HACE_30 = AHORA - 30 * DIA;
const CSV = process.argv.includes('--csv');

const ms = (v) => {
  if (!v) return 0;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v._seconds === 'number') return v._seconds * 1000;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? 0 : t;
};
const txt = (v) => String(v == null ? '' : v).trim();
const min = (v) => txt(v).toLowerCase();
const mediana = (xs) => {
  if (!xs.length) return null;
  const o = [...xs].sort((a, b) => a - b);
  const m = Math.floor(o.length / 2);
  return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2;
};

const nuevo = () => ({
  vistas: 0, vistas30: 0,
  contactos: 0, contactos30: 0, llamadas: 0, whatsapp: 0,
  conTaller: 0, conTaller30: 0,
  propuestas: 0, propuestas30: 0, solicitudesCotizadas: new Set(),
  aceptadas: 0, aceptadas30: 0,
  conductores30: new Set(),
  serviciosActivos: 0,
});

const leer = (col, ...campos) => db.collection(col).select(...campos).get();

const main = async () => {
  const proyecto = (admin.app().options.credential && admin.app().options.credential.projectId)
    || admin.app().options.projectId || '(desconocido)';

  const [usuarios, vistas, contactos, solicitudes, propuestas, servicios, subs] = await Promise.all([
    db.collection('Usuarios').where('typeUser', '==', 'Taller')
      .select('nombre', 'estado', 'status', 'createdAt').get(),
    leer('perfilViews', 'uid_taller', 'usuario.id', 'fecha_creacion'),
    leer('servicesContact', 'uid_taller', 'usuario.id', 'type', 'fecha_creacion'),
    leer('Solicitudes', 'uid_taller', 'uid_usuario', 'status', 'urgencia', 'categoriaId', 'fecha_solicitud'),
    leer('Propuestas', 'uid_taller', 'uid_solicitud', 'status', 'fecha_propuesta'),
    leer('Servicios', 'uid_taller', 'estatus'),
    leer('Subscripciones', 'status', 'monto', 'nombre'),
  ]);

  const uidsTaller = new Set(usuarios.docs.map((d) => d.id));
  const porTaller = new Map();
  const de = (uid) => {
    const k = txt(uid);
    if (!k) return null;
    if (!porTaller.has(k)) porTaller.set(k, nuevo());
    return porTaller.get(k);
  };
  // Un conductor cuenta para un taller si no es el propio taller.
  const conductor = (t, uidTaller, uidPersona, fecha) => {
    const p = txt(uidPersona);
    if (p && p !== txt(uidTaller) && !uidsTaller.has(p) && fecha >= HACE_30) t.conductores30.add(p);
  };

  const dudosos = { vistasSinTaller: 0, contactosSinTaller: 0, contactosSinFecha: 0, contactosSinTipo: 0, autovistas: 0 };

  vistas.forEach((d) => {
    const x = d.data() || {};
    const t = de(x.uid_taller);
    if (!t) { dudosos.vistasSinTaller += 1; return; }
    const quien = txt(x.usuario && x.usuario.id);
    if (quien && quien === txt(x.uid_taller)) { dudosos.autovistas += 1; return; }
    t.vistas += 1;
    if (ms(x.fecha_creacion) >= HACE_30) t.vistas30 += 1;
  });

  contactos.forEach((d) => {
    const x = d.data() || {};
    const t = de(x.uid_taller);
    if (!t) { dudosos.contactosSinTaller += 1; return; }
    const f = ms(x.fecha_creacion);
    if (!f) dudosos.contactosSinFecha += 1;
    const tipo = min(x.type);
    if (!tipo) dudosos.contactosSinTipo += 1;
    t.contactos += 1;
    if (f >= HACE_30) t.contactos30 += 1;
    if (tipo.includes('llamada')) t.llamadas += 1;
    if (tipo.includes('whats')) t.whatsapp += 1;
    conductor(t, x.uid_taller, x.usuario && x.usuario.id, f);
  });

  const primeraPropuesta = new Map(); // uid_solicitud → ms de la primera propuesta
  propuestas.forEach((d) => {
    const x = d.data() || {};
    const sid = txt(x.uid_solicitud);
    const f = ms(x.fecha_propuesta);
    if (sid && f && (!primeraPropuesta.has(sid) || f < primeraPropuesta.get(sid))) primeraPropuesta.set(sid, f);
    if (sid && !f && !primeraPropuesta.has(sid)) primeraPropuesta.set(sid, 0);
    const t = de(x.uid_taller);
    if (!t) return;
    t.propuestas += 1;
    if (f >= HACE_30) t.propuestas30 += 1;
    if (sid) t.solicitudesCotizadas.add(sid);
    if (min(x.status).startsWith('acept')) {
      t.aceptadas += 1;
      if (f >= HACE_30) t.aceptadas30 += 1;
    }
  });

  const global = {
    solicitudes: 0, solicitudes30: 0, conTaller: 0, conPropuesta: 0, aceptadas: 0,
    porEstado: {}, porUrgencia: {}, porCategoria: {}, conductores: new Set(), horasPrimera: [],
  };
  solicitudes.forEach((d) => {
    const x = d.data() || {};
    const f = ms(x.fecha_solicitud);
    global.solicitudes += 1;
    if (f >= HACE_30) global.solicitudes30 += 1;
    const est = txt(x.status) || '(sin estado)';
    global.porEstado[est] = (global.porEstado[est] || 0) + 1;
    const urg = txt(x.urgencia) || '(sin urgencia)';
    global.porUrgencia[urg] = (global.porUrgencia[urg] || 0) + 1;
    if (txt(x.uid_usuario)) global.conductores.add(txt(x.uid_usuario));
    if (min(x.status).includes('acept')) global.aceptadas += 1;
    const cat = txt(x.categoriaId) || '(sin categoría)';
    const c = global.porCategoria[cat] || (global.porCategoria[cat] = { solicitudes: 0, conPropuesta: 0 });
    c.solicitudes += 1;
    if (primeraPropuesta.has(d.id)) {
      global.conPropuesta += 1;
      c.conPropuesta += 1;
      const p = primeraPropuesta.get(d.id);
      if (p && f && p >= f) global.horasPrimera.push((p - f) / 3600000);
    }
    const t = de(x.uid_taller);
    if (!t) return;
    global.conTaller += 1;
    t.conTaller += 1;
    if (f >= HACE_30) t.conTaller30 += 1;
    conductor(t, x.uid_taller, x.uid_usuario, f);
  });

  servicios.forEach((d) => {
    const x = d.data() || {};
    const t = de(x.uid_taller);
    if (t && x.estatus === true) t.serviciosActivos += 1;
  });

  // Historial de planes. Un plan de pago "Aprobado" aquí NO prueba un cobro:
  // hay que contrastarlo con el comprobante antes de contarlo como ingreso.
  const planes = { total: 0, dePago: 0, dePagoAprobados: 0, porEstado: {}, porNombre: {} };
  subs.forEach((d) => {
    const x = d.data() || {};
    planes.total += 1;
    const est = txt(x.status) || '(sin estado)';
    planes.porEstado[est] = (planes.porEstado[est] || 0) + 1;
    const nom = txt(x.nombre) || '(sin nombre)';
    planes.porNombre[nom] = (planes.porNombre[nom] || 0) + 1;
    const monto = parseFloat(String(x.monto == null ? '' : x.monto).replace(',', '.')) || 0;
    if (monto > 0) {
      planes.dePago += 1;
      if (est === 'Aprobado') planes.dePagoAprobados += 1;
    }
  });

  const filas = [];
  usuarios.forEach((d) => {
    const u = d.data() || {};
    if (txt(u.status) === 'Eliminado') return;
    const a = porTaller.get(d.id) || nuevo();
    const alta = ms(u.createdAt);
    filas.push({
      uid: d.id,
      negocio: txt(u.nombre).slice(0, 32) || '(sin nombre)',
      estado: txt(u.estado),
      situacion: txt(u.status),
      diasAlta: alta ? Math.floor((AHORA - alta) / DIA) : '',
      servAct: a.serviciosActivos,
      conductores30: a.conductores30.size,
      vistas30: a.vistas30,
      contactos30: a.contactos30,
      conTaller30: a.conTaller30,
      propuestas30: a.propuestas30,
      aceptadas30: a.aceptadas30,
      vistas: a.vistas,
      contactos: a.contactos,
      llamadas: a.llamadas,
      whatsapp: a.whatsapp,
      conTaller: a.conTaller,
      cotizadas: a.solicitudesCotizadas.size,
      aceptadas: a.aceptadas,
    });
  });
  filas.sort((x, y) => y.conductores30 - x.conductores30 || y.aceptadas30 - x.aceptadas30
    || y.contactos30 - x.contactos30 || y.vistas30 - x.vistas30);

  if (CSV) {
    const cols = Object.keys(filas[0] || {});
    console.log(cols.join(','));
    filas.forEach((f) => console.log(cols.map((c) => `"${String(f[c]).replace(/"/g, '""')}"`).join(',')));
    return;
  }

  const aprobados = filas.filter((f) => f.situacion === 'Aprobado');
  const cuantos = (fn) => aprobados.filter(fn).length;
  const med = mediana(global.horasPrimera);
  console.log('Proyecto de Firebase:', proyecto);
  console.log('');
  console.log('=== RESUMEN (últimos 30 días salvo que diga "total") ===');
  console.log('Talleres (sin eliminados):', filas.length, '| aprobados:', aprobados.length);
  console.log('Aprobados con 3 o más conductores distintos:', cuantos((f) => f.conductores30 >= 3));
  console.log('Aprobados con 1 o 2 conductores distintos:', cuantos((f) => f.conductores30 >= 1 && f.conductores30 < 3));
  console.log('Aprobados con alguna propuesta aceptada:', cuantos((f) => f.aceptadas30 > 0));
  console.log('Aprobados con alguna vista:', cuantos((f) => f.vistas30 > 0));
  console.log('Aprobados sin ninguna actividad:',
    cuantos((f) => f.vistas30 + f.contactos30 + f.propuestas30 + f.conTaller30 === 0));
  console.log('Aprobados sin ningún servicio activo:', cuantos((f) => f.servAct === 0));
  console.log('Aprobados con menos de 30 días de alta:', cuantos((f) => f.diasAlta !== '' && f.diasAlta < 30));
  console.log('');
  console.log('Solicitudes: total', global.solicitudes, '| últimos 30 días', global.solicitudes30,
    '| conductores distintos (total)', global.conductores.size);
  console.log('  con al menos una propuesta:', global.conPropuesta, '| aceptadas:', global.aceptadas,
    '| con taller asignado:', global.conTaller);
  console.log('  horas hasta la primera propuesta (mediana):', med == null ? 'sin datos' : med.toFixed(1),
    '| solicitudes medidas:', global.horasPrimera.length);
  console.log('  por estado:', JSON.stringify(global.porEstado));
  console.log('  por urgencia:', JSON.stringify(global.porUrgencia));
  console.log('  por categoría (id → solicitudes / con propuesta):',
    JSON.stringify(Object.fromEntries(Object.entries(global.porCategoria)
      .map(([k, v]) => [k, `${v.solicitudes}/${v.conPropuesta}`]))));
  console.log('');
  console.log('Planes (colección Subscripciones): total', planes.total, '| de pago', planes.dePago,
    '| de pago con estado Aprobado', planes.dePagoAprobados);
  console.log('  por estado:', JSON.stringify(planes.porEstado));
  console.log('  por nombre:', JSON.stringify(planes.porNombre));
  console.log('');
  console.log('Registros dudosos (no contados o a revisar):', JSON.stringify(dudosos));
  console.log('');
  console.log('=== POR TALLER (ordenado por conductores distintos en 30 días) ===');
  console.table(filas.map(({ uid, ...resto }) => resto));
};

main()
  .catch((e) => {
    console.error('No se pudo completar la consulta:', e && e.message);
    process.exitCode = 1;
  })
  .finally(() => admin.app().delete().catch(() => {}));
