// Cambia la clave de descarga de los documentos sensibles enlazados desde las
// fichas de Usuarios (RIF y permiso de los talleres, licencias y certificados
// de los conductores, comprobantes guardados en la ficha…).
//
// Hasta diciembre de 2026 la ficha pública (getUserByUid, sin sesión)
// entregaba esos enlaces con su clave. Cerrar la ficha no invalida los
// enlaces que alguien haya copiado; con una clave nueva, los viejos dejan de
// abrir el archivo.
//
// Sin cortar nada en medio: 1) a cada archivo se le añade la clave nueva
// (la vieja sigue valiendo), 2) se guardan los enlaces nuevos en Usuarios y
// en cualquier otro documento que enlace el mismo archivo (Subscripciones,
// Vehiculos), 3) se quita la clave vieja.
//
// Si se corta a mitad, basta con volver a ejecutarlo: rota otra vez los mismos
// archivos y termina con una sola clave válida por archivo. Cada documento se
// actualiza en una transacción con su valor actual (no con el leído al
// empezar), para no pisar cambios hechos mientras corre. Conviene ejecutarlo
// después de desplegar la ficha pública sin documentos, y con el panel sin
// uso, para que nadie vuelva a guardar un enlace viejo.
//
// Sin --aplicar solo cuenta lo que haría (no cambia nada).
//   node scripts/rotar-claves-documentos.js
//   node scripts/rotar-claves-documentos.js --aplicar
const crypto = require('crypto');
const { db, bucket } = require('../src/firebase');
const { esRutaSensible, urlConClave, rutaDesdeUrl } = require('../src/services/archivosPrivados');

const APLICAR = process.argv.includes('--aplicar');
const CON_CLAVE = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/`;

const esObjetoSimple = (v) =>
  !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype && typeof v.toDate !== 'function';

/** ¿Es un enlace con clave a un archivo sensible de este bucket? */
const esEnlace = (v) => typeof v === 'string' && v.startsWith(CON_CLAVE) && esRutaSensible(rutaDesdeUrl(v));

const rutasEn = (v, salida) => {
  if (esEnlace(v)) salida.add(rutaDesdeUrl(v));
  else if (Array.isArray(v)) v.forEach((x) => rutasEn(x, salida));
  else if (esObjetoSimple(v)) Object.values(v).forEach((x) => rutasEn(x, salida));
  return salida;
};

const reemplazar = (v, nuevos) => {
  if (esEnlace(v)) return nuevos.get(rutaDesdeUrl(v)) || v; // solo los archivos rotados
  if (Array.isArray(v)) return v.map((x) => reemplazar(x, nuevos));
  if (esObjetoSimple(v)) {
    const c = {};
    Object.keys(v).forEach((k) => {
      c[k] = reemplazar(v[k], nuevos);
    });
    return c;
  }
  return v;
};

(async () => {
  const snap = await db.collection('Usuarios').get();
  const afectados = []; // { ref, campos }
  const rutas = new Set();
  snap.docs.forEach((d) => {
    const data = d.data() || {};
    const campos = {};
    Object.keys(data).forEach((k) => {
      const r = rutasEn(data[k], new Set());
      if (r.size) {
        campos[k] = data[k];
        r.forEach((x) => rutas.add(x));
      }
    });
    if (Object.keys(campos).length) afectados.push({ ref: d.ref, campos });
  });
  console.log(`Usuarios: ${snap.size} fichas, ${afectados.length} con enlaces a documentos sensibles.`);
  console.log(`Archivos enlazados: ${rutas.size}`);

  // Otros documentos que enlazan esos mismos archivos (si no, se romperían).
  const otras = [
    ['Subscripciones', await db.collection('Subscripciones').get()],
    ['Vehiculos', await db.collectionGroup('Vehiculos').get()],
  ];
  otras.forEach(([nombre, s2]) => {
    let n = 0;
    s2.docs.forEach((d) => {
      const data = d.data() || {};
      const campos = {};
      Object.keys(data).forEach((k) => {
        const r = rutasEn(data[k], new Set());
        if ([...r].some((x) => rutas.has(x))) campos[k] = data[k];
      });
      if (Object.keys(campos).length) {
        afectados.push({ ref: d.ref, campos });
        n += 1;
      }
    });
    console.log(`${nombre}: ${n} documentos enlazan alguno de esos archivos.`);
  });

  // Clave nueva por archivo; se conserva la vieja hasta el final.
  const cambios = []; // { archivo, nueva, viejas }
  const nuevos = new Map();
  let faltan = 0;
  for (const ruta of rutas) {
    const archivo = bucket.file(ruta);
    const [existe] = await archivo.exists();
    if (!existe) {
      faltan += 1;
      continue;
    }
    const [meta] = await archivo.getMetadata();
    const viejas = String((meta.metadata && meta.metadata.firebaseStorageDownloadTokens) || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    const nueva = crypto.randomUUID();
    cambios.push({ archivo, nueva, viejas });
    nuevos.set(ruta, urlConClave(ruta, nueva));
  }
  console.log(`Con clave nueva: ${cambios.length}. No existen en Storage: ${faltan}.`);

  if (!APLICAR) {
    console.log('Nada cambiado (falta --aplicar).');
    process.exit(0);
  }

  for (const { archivo, nueva, viejas } of cambios) {
    await archivo.setMetadata({ metadata: { firebaseStorageDownloadTokens: [nueva, ...viejas].join(',') } });
  }
  console.log('1/3 Claves nuevas añadidas (las viejas siguen valiendo).');

  for (const { ref, campos } of afectados) {
    await db.runTransaction(async (t) => {
      const snap = await t.get(ref);
      if (!snap.exists) return;
      const actual = snap.data() || {};
      const c = {};
      Object.keys(campos).forEach((k) => {
        if (!(k in actual)) return;
        const nuevo = reemplazar(actual[k], nuevos);
        if (JSON.stringify(nuevo) !== JSON.stringify(actual[k])) c[k] = nuevo;
      });
      if (Object.keys(c).length) t.update(ref, c);
    });
  }
  console.log(`2/3 Enlaces nuevos guardados en ${afectados.length} documentos.`);

  let quitadas = 0;
  for (const { archivo, nueva } of cambios) {
    try {
      await archivo.setMetadata({ metadata: { firebaseStorageDownloadTokens: nueva } });
      quitadas += 1;
    } catch (e) {
      console.log(`  no se pudo quitar la clave vieja de un archivo: ${e.message}`);
    }
  }
  console.log(`3/3 Claves viejas quitadas en ${quitadas} de ${cambios.length} archivos. Listo.`);
  process.exit(0);
})().catch((e) => {
  console.error('Error:', e.message);
  process.exit(1);
});
