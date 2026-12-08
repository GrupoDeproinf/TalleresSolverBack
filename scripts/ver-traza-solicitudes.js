// Muestra la traza del envío de las últimas solicitudes. SOLO LECTURA.
// (Revisado con Codex.)
//
//   cd /var/www/html/TalleresSolverBack
//   node scripts/ver-traza-solicitudes.js            (las últimas 20)
//   node scripts/ver-traza-solicitudes.js --n=50
//
// Por cada solicitud: a cuántos negocios podía llegar, cuántos tenían
// notificaciones activas y cuántos avisos aceptó Firebase. Solo hay traza de
// las solicitudes creadas después de desplegar trazaSolicitud.js.
const { admin, db } = require('../src/firebase');

const main = async () => {
  const arg = process.argv.find((a) => a.startsWith('--n='));
  const n = Math.min(Math.max(parseInt(arg ? arg.slice(4) : '20', 10) || 20, 1), 200);

  const snap = await db.collection('SolicitudesTraza').orderBy('fecha', 'desc').limit(n).get();
  console.log(`Solicitudes con traza (últimas ${n}): ${snap.size}`);
  if (snap.empty) return;

  const filas = [];
  for (const d of snap.docs) {
    const t = d.data() || {};
    const s = await db.collection('Solicitudes').doc(d.id).get();
    const sol = s.exists ? (s.data() || {}) : {};
    const f = t.fecha && typeof t.fecha.toDate === 'function' ? t.fecha.toDate() : null;
    filas.push({
      solicitud: sol.codigo_solicitud || d.id.slice(0, 8),
      fecha: f ? f.toLocaleString('es-VE', { timeZone: 'America/Caracas', hour12: false }) : '',
      tipo: t.tipo || '',
      ubicacion: t.conductor_con_ubicacion ? 'sí' : 'NO',
      enCategoria: t.negocios_en_categoria == null ? '-' : t.negocios_en_categoria,
      enRadio: t.negocios_en_radio == null ? '-' : t.negocios_en_radio,
      candidatos: t.candidatos || 0,
      conNotif: t.con_notificaciones || 0,
      aceptados: t.avisos_aceptados || 0,
      rechazados: t.avisos_rechazados || 0,
      estado: sol.status || '(sin solicitud)',
    });
  }
  console.table(filas);

  const sinNadie = filas.filter((x) => x.aceptados === 0).length;
  console.log(`Con 0 avisos aceptados entre las últimas ${filas.length} trazas: ${sinNadie}`);
  console.log('(Incluye las que no tenían candidatos o ninguno con notificaciones. Que Firebase acepte un aviso no confirma que el negocio lo haya visto.)');
};

main()
  .catch((e) => {
    console.error('No se pudo completar:', e && e.message);
    process.exitCode = 1;
  })
  .finally(() => admin.app().delete().catch(() => {}));
