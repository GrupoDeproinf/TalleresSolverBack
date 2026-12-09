// Catálogo de servicios que usa el registro de negocios (lista del cliente).
//
// Ocho áreas con sus servicios. El negocio elige los servicios que hace
// (selector de burbujas en la app) y puede agregar otros que no estén.
// Para que los conductores lo sigan encontrando, cada área se relaciona con
// las categorías que ya existen en el panel (colección Categorias): al
// registrarse, el negocio queda asociado a esas categorías.
//
// Requerimiento «Negocios 1» (opción 1): el conductor ve estas mismas áreas
// (grupos) en la app, no las categorías del panel. Cada categoría pertenece a
// UN solo grupo (ver grupoDeCategoria); el filtro por grupo busca en todas
// sus categorías. Los servicios no se mueven.

const { db } = require('../firebase');

const CATALOGO = [
  {
    id: 'mantenimiento',
    nombre: 'Mantenimiento preventivo',
    icono: 'oil',
    servicios: [
      'Cambio de aceite y filtro',
      'Filtro de aire y de cabina',
      'Filtro de combustible',
      'Líquido de frenos y de dirección',
      'Refrigerante y anticongelante',
      'Afinación mayor y menor',
      'Revisión de puntos de seguridad',
      'Bujías y cables de encendido',
    ],
    relacionadas: ['cambio de aceite', 'mecanica'],
  },
  {
    id: 'frenos',
    nombre: 'Frenos',
    icono: 'car-brake-alert',
    servicios: ['Pastillas de freno', 'Rectificado de discos', 'Bomba de freno y bombines', 'Sistema ABS'],
    relacionadas: ['frenos'],
  },
  {
    id: 'suspension',
    nombre: 'Tren delantero, suspensión y dirección',
    icono: 'steering',
    servicios: [
      'Alineación computarizada',
      'Balanceo de neumáticos',
      'Rotación de neumáticos',
      'Amortiguadores y resortes',
      'Terminales, rótulas y bieletas',
      'Bujes y horquillas',
      'Cremallera de dirección',
    ],
    relacionadas: ['tren delantero', 'direccion y suspension', 'neumaticos'],
  },
  {
    id: 'electrico',
    nombre: 'Eléctrico y electrónico',
    icono: 'car-battery',
    servicios: [
      'Batería: prueba, carga y cambio',
      'Alternador',
      'Motor de arranque',
      'Escáner y luz de Check Engine',
      'Diagnóstico de sensores',
      'Bombillos, faros y calaveras',
      'Vidrios eléctricos y seguros',
    ],
    relacionadas: ['electroauto', 'escaneo', 'ecu', 'alarmas'],
  },
  {
    id: 'climatizacion',
    nombre: 'Aire acondicionado',
    icono: 'snowflake',
    servicios: [
      'Recarga de gas refrigerante',
      'Detección de fugas',
      'Compresor de aire acondicionado',
      'Condensador o evaporador',
      'Limpieza de ductos',
    ],
    relacionadas: ['aire acondicionado'],
  },
  {
    id: 'motor',
    nombre: 'Mecánica de motor',
    icono: 'engine',
    servicios: [
      'Correa o cadena de tiempo',
      'Correas de accesorios',
      'Empacadura de cámara',
      'Fugas de aceite',
      'Ajuste o reconstrucción de motor',
    ],
    relacionadas: ['mecanica', 'inyectores', 'radiadores', 'metalmecanica'],
  },
  {
    id: 'transmision',
    nombre: 'Caja y embrague',
    icono: 'car-shift-pattern',
    servicios: [
      'Kit de embrague (clutch)',
      'Aceite de caja sincrónica',
      'Diagnóstico de caja automática',
      'Aceite y filtro de caja automática',
      'Reparación de caja automática',
      'Juntas homocinéticas y cubrepolvos',
      'Semiejes (tripoides)',
      'Diferencial',
    ],
    relacionadas: ['mecanica'],
  },
  {
    id: 'escape',
    nombre: 'Escape y emisiones',
    icono: 'pipe',
    servicios: ['Silenciadores y tubos', 'Soldadura de soportes', 'Catalizador', 'Válvula EGR'],
    relacionadas: ['silenciadores', 'escape'],
  },
  // Áreas que ya existían en la app y no estaban en la lista del cliente
  // (se agregaron a pedido del cliente para no perderlas).
  {
    id: 'latoneria',
    nombre: 'Latonería y pintura',
    icono: 'spray',
    servicios: [
      'Latonería y enderezado',
      'Pintura completa',
      'Pintura por pieza',
      'Reparación de parachoques',
      'Retoques y rayones',
      'Pulitura y brillo',
    ],
    relacionadas: ['latoneria', 'pintura'],
  },
  {
    id: 'autolavado',
    nombre: 'Autolavado',
    icono: 'car-wash',
    servicios: ['Lavado exterior', 'Lavado completo', 'Lavado de motor', 'Aspirado y limpieza interior', 'Lavado de tapicería', 'Encerado'],
    relacionadas: ['autolavado', 'lavado'],
  },
  {
    id: 'tapiceria',
    nombre: 'Tapicería',
    icono: 'car-seat',
    servicios: ['Tapizado de asientos', 'Forros para asientos', 'Techo interior', 'Alfombras', 'Reparación de cuero y vinil'],
    relacionadas: ['tapiceria'],
  },
  {
    id: 'vidrios',
    nombre: 'Parabrisas y vidrios',
    icono: 'car-windshield',
    servicios: ['Cambio de parabrisas', 'Reparación de parabrisas', 'Vidrios laterales y trasero', 'Papel ahumado'],
    relacionadas: ['parabrisas', 'vidrio'],
  },
  {
    id: 'gas',
    nombre: 'Gas vehicular',
    icono: 'gas-cylinder',
    servicios: ['Instalación de sistema a gas', 'Mantenimiento del sistema a gas', 'Revisión de fugas', 'Cambio de cilindro'],
    relacionadas: ['gas'],
  },
  {
    id: 'motos',
    nombre: 'Taller de motos',
    icono: 'motorbike',
    servicios: ['Mantenimiento de motos', 'Mecánica de motos', 'Frenos de motos', 'Electricidad de motos', 'Cauchos de motos'],
    relacionadas: ['motos'],
  },
  {
    // Para el taller de mecánica en general: la categoría «Mecanica» del
    // panel (un tercio de los servicios publicados) no se puede repartir
    // entre los demás grupos.
    id: 'mecanica_general',
    nombre: 'Mecánica general',
    icono: 'wrench',
    servicios: ['Mecánica general', 'Mecánica ligera', 'Diagnóstico general', 'Revisión general', 'Soldadura vehicular'],
    relacionadas: ['mecanica'],
  },
];

const ID_GRUPOS = new Set(CATALOGO.map((g) => g.id));
const GRUPO_POR_DEFECTO = 'mecanica_general';

// Grupo de cada categoría del panel que existía al hacer el cambio (id del
// documento en Categorias → id del grupo). Una categoría puede llevar su
// propio campo `grupo` (texto con el id) y entonces manda ese.
const GRUPO_POR_CATEGORIA = {
  UcCj4RBHroywiN2SSc4W: 'mantenimiento', // Cambio de Aceite
  gLaeefFG7tlqMANTYDw7: 'frenos', // SERVICIO DE FRENOS
  '4wUydb5AmzeAPfWLwpWs': 'suspension', // Neumaticos y Rines
  '9WqqDOUq6xdKAvP5e5Yi': 'suspension', // Tren Delantero
  bR8M6tnogRGlcHpQsedZ: 'suspension', // Servicio de Dirección y Suspensión
  '8nHYjpkYdcbzwPSZ66II': 'electrico', // Revision y reparación de ECU
  Px5E0zYsK31KmOhaDFVr: 'electrico', // Alarmas y GPS
  RN6RoOskCnKsH9v3ZzkI: 'electrico', // Electroauto
  VCRSxAQmlnJCyZ0OKBVs: 'electrico', // ESCANEO AUTOMOTRIZ
  G9JEvhywOixtQ26H0k2h: 'climatizacion', // Aire Acondicionado
  '80RxtiQscVPRHOC7DhqI': 'motor', // Radiadores
  '87G16vobjLLFnl2YVUbG': 'motor', // Metalmecanica
  ElndmXGHV8pql0d7pJxY: 'motor', // Limpieza de Inyectores
  gXwMtj6OfL5yUOwqLo58: 'escape', // Silenciadores y tubos de escape
  fOSmGfloqBAhm8BM1D3h: 'latoneria', // Latoneria y Pintura
  t1CVJLrXrDKTq06CrVEL: 'autolavado', // Autolavado
  umi4TXIlkADXB2ekDKAZ: 'tapiceria', // Tapiceria Automotriz
  goQi0fsot8jO3hHoR1K6: 'vidrios', // Parabrisas
  p5geSGdbPscb6IJZMJgS: 'gas', // GAS
  HXcsZNhN2IWGzTyibdvx: 'motos', // Taller de Motos
  ywC3y3IwHtb8dxzDzI3Q: 'mecanica_general', // Mecanica
};

const sinAcentos = (v) =>
  String(v || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();

let cache = { en: 0, categorias: [] };
const categoriasActivas = async () => {
  if (Date.now() - cache.en < 10 * 60 * 1000) return cache.categorias;
  const snap = await db.collection('Categorias').get();
  cache = {
    en: Date.now(),
    categorias: snap.docs
      .map((d) => ({ uid: d.id, ...(d.data() || {}) }))
      .filter((c) => c.estatus !== false && String(c.nombre || '').trim())
      .map((c) => ({
        uid: c.uid,
        nombre: String(c.nombre).trim(),
        grupo: typeof c.grupo === 'string' ? c.grupo.trim() : '',
        imagen: typeof c.imageUrl === 'string' && /^https:\/\//.test(c.imageUrl) ? c.imageUrl : '',
      })),
  };
  return cache.categorias;
};

/** ¿El nombre de la categoría coincide con las palabras del grupo? */
const coincideTexto = (grupo, categoria) => {
  // Coincide al comienzo de una palabra: "mecanica" no debe tomar "Metalmecanica".
  const n = ` ${sinAcentos(categoria.nombre)}`;
  return (grupo.relacionadas || []).some((r) => n.includes(` ${r}`) || (r === 'metalmecanica' && n.includes(r)));
};

/**
 * El único grupo de una categoría. Manda su campo `grupo` si es válido; si
 * no, la tabla de arriba; si es una categoría nueva, el primer grupo cuyas
 * palabras coincidan; y si ninguno, «Mecánica general». Función pura.
 */
const grupoDeCategoria = (categoria) => {
  if (!categoria) return GRUPO_POR_DEFECTO;
  if (ID_GRUPOS.has(categoria.grupo)) return categoria.grupo;
  if (GRUPO_POR_CATEGORIA[categoria.uid]) return GRUPO_POR_CATEGORIA[categoria.uid];
  const g = CATALOGO.find((x) => coincideTexto(x, categoria));
  return g ? g.id : GRUPO_POR_DEFECTO;
};

/** Categorías del panel que pertenecen a un área del catálogo. */
const categoriasDeGrupo = (grupo, categorias) =>
  categorias.filter((c) => grupoDeCategoria(c) === grupo.id);

/**
 * Categoría con la que se crea un servicio de ese grupo (formulario ya
 * elegido). Un grupo sin categoría propia (p. ej. «Caja y embrague») usa la
 * de «Mecánica general».
 */
const categoriaParaServicios = (grupo, categorias) => {
  const propias = categoriasDeGrupo(grupo, categorias);
  if (propias.length) return propias[0];
  return categorias.find((c) => grupoDeCategoria(c) === GRUPO_POR_DEFECTO) || null;
};

/** Catálogo con las categorías del panel ya resueltas. */
const catalogoResuelto = async () => {
  const categorias = await categoriasActivas().catch(() => []);
  return CATALOGO.map((g) => {
    const propias = categoriasDeGrupo(g, categorias).map(({ uid, nombre }) => ({ uid, nombre }));
    const sugerida = categoriaParaServicios(g, categorias);
    return {
      id: g.id,
      nombre: g.nombre,
      icono: g.icono,
      servicios: g.servicios,
      // Las apps anteriores toman la primera de `categorias` para el
      // formulario: a un grupo sin categoría propia se le da la sugerida.
      categorias: propias.length ? propias : sugerida ? [{ uid: sugerida.uid, nombre: sugerida.nombre }] : [],
      // Filtro del conductor (app 1.4.15+): solo las categorías propias.
      uids_categoria: propias.map((c) => c.uid),
      // Foto de la tarjeta en la pestaña Categorías: la de su primera categoría.
      imagen: ([...categoriasDeGrupo(g, categorias), sugerida].find((c) => c && c.imagen) || {}).imagen || '',
    };
  });
};

/** GET /api/usuarios/catalogoServicios  (pública: se usa en el registro) */
const obtenerCatalogo = async (req, res) => {
  try {
    return res.status(200).send({ grupos: await catalogoResuelto() });
  } catch (error) {
    console.error('catalogoServicios:', error && error.message);
    return res.status(500).send({ message: 'No pudimos cargar los servicios.' });
  }
};

const texto = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);

/**
 * Limpia lo que envía la app: [{grupo, servicio, personalizado}] → máx. 80.
 * Los servicios del catálogo se aceptan tal cual; los personalizados como
 * texto corto. Función pura.
 */
const limpiarEspecialidades = (lista) => {
  const ids = new Set(CATALOGO.map((g) => g.id));
  const vistos = new Set();
  const salida = [];
  (Array.isArray(lista) ? lista : []).forEach((e) => {
    const grupo = ids.has(e && e.grupo) ? e.grupo : 'otros';
    const servicio = texto(e && e.servicio, 60);
    if (!servicio) return;
    const k = `${grupo}|${sinAcentos(servicio)}`;
    if (vistos.has(k)) return;
    vistos.add(k);
    const delCatalogo = CATALOGO.some((g) => g.id === grupo && g.servicios.includes(servicio));
    salida.push({ grupo, servicio, personalizado: !delCatalogo });
  });
  return salida.slice(0, 80);
};

/** Categorías del panel que corresponden a las especialidades elegidas. */
const categoriasDeEspecialidades = async (especialidades) => {
  const categorias = await categoriasActivas().catch(() => []);
  const grupos = new Set(especialidades.map((e) => e.grupo));
  const porUid = new Map();
  CATALOGO.filter((g) => grupos.has(g.id)).forEach((g) => {
    const propias = categoriasDeGrupo(g, categorias);
    const lista = propias.length ? propias : [categoriaParaServicios(g, categorias)].filter(Boolean);
    lista.forEach((c) => porUid.set(c.uid, { uid: c.uid, nombre: c.nombre }));
  });
  return [...porUid.values()];
};

module.exports = {
  CATALOGO,
  GRUPO_POR_CATEGORIA,
  grupoDeCategoria,
  categoriasDeGrupo,
  obtenerCatalogo,
  catalogoResuelto,
  limpiarEspecialidades,
  categoriasDeEspecialidades,
};
