// controllers/locationController.js
const admin = require('firebase-admin');
const { limpiarUsuarioPublico } = require('../middlewares/auth');
const db = admin.firestore();

function calcularDistancia(lat1, lon1, lat2, lon2) {
  const R = 6371; // km
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}
function toRad(value) {
  return (value * Math.PI) / 180;
}

const getNearby = async (req, res) => {
  try {
    const { lat, lng, radio } = req.body;

    if (!lat || !lng || !radio) {
      return res.status(400).json({
        error: 'Se requieren lat, lng y radio para buscar talleres cercanos.',
      });
    }

    const result = await db
      .collection('Usuarios')
      .where('status', '==', 'Aprobado')
      .where('typeUser', '==', 'Taller')
      .get();

    if (result.empty) {
      return res.status(404).json({ error: 'No se encontraron talleres.' });
    }

    // Los negocios solo a domicilio no aparecen en el mapa (no publican su base).
    const talleres = result.docs.filter((doc) => (doc.data() || {}).modalidad !== 'domicilio').map((doc) => {
      const data = doc.data();
      const distancia = calcularDistancia(lat, lng, data?.ubicacion?.lat, data?.ubicacion?.lng);
      return {
        id: doc.id,
        // Ruta pública: sin token de notificaciones ni otros campos privados.
        ...limpiarUsuarioPublico(data, req.sesion, doc.id),
        distancia,
      };
    });
    console.log(`Talleres encontrados: ${talleres.length}`);
    console.log(`Buscando talleres en un radio de ${radio} km desde (${lat}, ${lng})`);
    
    console.log(`Distancias calculadas: ${talleres.map(t => t.distancia).join(', ')}`);
    const cercanos = talleres
      .filter((t) => t.distancia <= radio)
      .sort((a, b) => a.distancia - b.distancia);
    console.log(`Talleres encontrados: ${talleres.length}`);

    console.log(`Talleres cercanos encontrados: ${cercanos.length}`);
    if (cercanos.length === 0) {
      return res.status(404).json({ error: 'No se encontraron talleres cercanos.' });
    }

    console.log(`Talleres cercanos: ${cercanos.map(t => t.id).join(', ')}`);
    console.log(`Distancia promedio: ${cercanos.reduce((sum, t) => sum + t.distancia, 0) / cercanos.length} km`);

    return res.status(200).json({ talleres: cercanos });
  } catch (error) {
    console.error('Error al buscar talleres cercanos:', error);
    return res.status(500).json({ error: 'Error interno del servidor' });
  }
};

const getNearbyWithCategories = async (req, res) => {
  try {
    const { lat, lng, radio } = req.body;

    if (!lat || !lng || !radio) {
      return res.status(400).json({
        error: 'Se requieren lat, lng y radio para buscar talleres cercanos.',
      });
    }

    console.log(`🔍 Buscando talleres cerca de (${lat}, ${lng}) en un radio de ${radio} km`);

    const result = await db
      .collection("Usuarios")
      .where("status", "==", "Aprobado")
      .where("typeUser", "==", "Taller")
      .get();

    const docsConSubscripcionAprobada = result.docs.filter((doc) => {
      // Los negocios solo a domicilio no aparecen en el mapa.
      if (doc.data()?.modalidad === 'domicilio') return false;
      const sub = doc.data()?.subscripcion_actual;
      return sub != null && typeof sub === "object" && sub.status === "Aprobado";
    });

    if (docsConSubscripcionAprobada.length === 0) {
      console.log('❌ No se encontraron talleres con subscripción aprobada.');
      return res.status(404).json({ error: 'No se encontraron talleres.' });
    }

    const talleres = await Promise.all(

      docsConSubscripcionAprobada.map(async (doc) => {
        const data = doc.data();
        const tallerId = doc.id;
        const ubicacion = data?.ubicacion;

        const distancia = calcularDistancia(lat, lng, ubicacion?.lat, ubicacion?.lng);

        console.log(`📍 Taller: ${tallerId}, distancia: ${distancia.toFixed(2)} km`);

        // Buscar servicios del taller
        const serviciosSnapshot = await db
          .collection("Servicios")
          .where("uid_taller", "==", tallerId)
          .get();

        console.log(`🛠️ Servicios del taller ${tallerId}: ${serviciosSnapshot.docs.length}`);

        // Construcción de categorías únicas por uid
        const categoriasMap = new Map();

        serviciosSnapshot.docs.forEach((servDoc, index) => {
          const servData = servDoc.data();
          const uid_categoria = servData?.uid_categoria ?? 'sin_id';
          const nombre_categoria = servData?.nombre_categoria ?? servData.categoria;

          // Solo guardar si no existe o si el nombre previo era "Sin nombre"
          if (!categoriasMap.has(uid_categoria) || categoriasMap.get(uid_categoria) === 'Sin nombre') {
            categoriasMap.set(uid_categoria, nombre_categoria ?? 'Sin nombre');
          }
        });

        const categoriasUnicas = Array.from(categoriasMap.entries()).map(([id, nombre]) => ({
          uid_categoria: id,
          nombre_categoria: nombre,
        }));

        return {
          id: tallerId,
          // Ruta pública: sin token de notificaciones ni otros campos privados.
        ...limpiarUsuarioPublico(data, req.sesion, tallerId),
          distancia,
          categorias: categoriasUnicas,
        };
      })

      
    );

    const cercanos = talleres
      .filter((t) => t.distancia <= radio)
      .sort((a, b) => a.distancia - b.distancia);

    console.log(`📦 Total talleres encontrados: ${talleres.length}`);
    console.log(`📦 Talleres dentro del radio (${radio} km): ${cercanos.length}`);
    console.log(
      `📦 IDs de talleres cercanos:`,
      cercanos.map((t) => t.id).join(', ')
    );

    if (cercanos.length === 0) {
      return res.status(404).json({ error: 'No se encontraron talleres cercanos.' });
    }

    return res.status(200).json({ talleres: cercanos });

  } catch (error) {
    console.error('🔥 Error al buscar talleres cercanos con categorías:', error);
    return res.status(500).json({ error: 'Error interno del servidor' });
  }
};

module.exports = { getNearby, getNearbyWithCategories };
