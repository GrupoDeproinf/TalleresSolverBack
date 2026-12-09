const admin = require("firebase-admin");

/** Datos del taller que se pueden mostrar a cualquier conductor. */
// Ficha del taller que acompaña a cada servicio: la misma vista pública que
// getUserByUid (sin documentos ni datos internos).
const tallerPublico = t => require("../middlewares/auth").limpiarUsuarioPublico(t, null, null);
const { db } = require("../firebase");

const { getAuth, signInWithEmailAndPassword } = require("firebase/auth");
const { getFirestore } = require("firebase-admin/firestore");
const { app } = require("../../firebaseConfig"); // Asegúrate de la ruta correcta
const { limpiarUsuarioPublico, esStaff } = require('../middlewares/auth');
const { resenaPublica, errorPuntuacion, autorDeResena, autorPublico: autorPublicoDe } = require('./resenas');

const getServicios = async (req, res) => {
  // Cambia el orden de req y res
  try {
    // Paso 1: Obtener todos los servicios
    const serviciosSnapshot = await db
      .collection("Servicios")
      .where("estatus", "==", true)
      .get();

    // Crear un array para almacenar los servicios con sus talleres asociados
    const serviciosConTalleres = [];

    // Iterar sobre los servicios y buscar los talleres relacionados
    for (const servicioDoc of serviciosSnapshot.docs) {
      const servicioData = servicioDoc.data();

      // Agregar el uid del servicio al objeto de datos
      servicioData.uid_servicio = servicioDoc.id;

      // serviciosConTalleres contendrá los objetos con el `uid_servicio` incluido

      // Obtener el UID del taller del servicio
      const uidTaller = servicioData.uid_taller;

      // Validar que uid_taller exista y sea una cadena válida
      if (
        uidTaller &&
        typeof uidTaller === "string" &&
        uidTaller.trim() !== ""
      ) {
        // Obtener el taller asociado al servicio usando el uid_taller
        const tallerSnapshot = await db
          .collection("Usuarios")
          .doc(uidTaller)
          .get();

        // Solo agregar el servicio si el taller existe y está aprobado
        if (tallerSnapshot.exists) {
          const tallerData = tallerSnapshot.data();
          
          // Verificar que el taller esté aprobado
          if (tallerData.status === "Aprobado") {
            // Agregar el servicio junto con el taller a la lista
            serviciosConTalleres.push({
              ...servicioData,
              taller: tallerPublico(tallerData),
            });
          } else {
            console.warn(
              `Taller ${uidTaller} no está aprobado para el servicio ${servicioDoc.id}. Servicio excluido.`
            );
          }
        } else {
          console.warn(
            `Taller no encontrado para el servicio ${servicioDoc.id}. Servicio excluido.`
          );
        }
      } else {
        console.warn(
          `UID de taller no válido para el servicio ${servicioDoc.id}`
        );
      }
    }
    res.send(serviciosConTalleres);
  } catch (error) {
    console.error("Error obteniendo servicios y talleres:", error);
    res.status(500).send("Error obteniendo servicios y talleres.");
  }
};


const getDistanceKm = (lat1, lon1, lat2, lon2) => {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
};

/** Obtiene lat y lng desde taller.ubicacion (soporta .lat/.lng o .latitude/.longitude como en GeoPoint) */
const getLatLngFromUbicacion = (ubicacion) => {
  if (!ubicacion || typeof ubicacion !== "object") return { lat: NaN, lng: NaN };
  const lat = ubicacion.lat ?? ubicacion.latitude;
  const lng = ubicacion.lng ?? ubicacion.longitude;
  return {
    lat: lat != null ? Number(lat) : NaN,
    lng: lng != null ? Number(lng) : NaN,
  };
};

const calculateAverageScore = (comments) => {
  if (!Array.isArray(comments) || comments.length === 0) return 0;
  const totalScore = comments.reduce(
    // Las reseñas viejas pueden traer la puntuación como texto ("5"): sin
    // convertirla, la suma concatenaba ("054") y el promedio salía en 5.
    (sum, comment) => sum + (Number(String(comment?.puntuacion ?? "").replace(",", ".")) || 0),
    0,
  );
  const averageScore = totalScore / comments.length;
  return Math.min(Math.max(Math.ceil(averageScore), 0), 5);
};

const fetchCalificacionesServicio = async (uidService) => {
  const snap = await db
    .collection("Servicios")
    .doc(uidService)
    .collection("calificaciones")
    .get();
  if (snap.empty) return [];
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
};

const enriquecerServiciosConPuntuacion = async (items) => {
  if (!Array.isArray(items) || items.length === 0) return [];
  return Promise.all(
    items.map(async (item) => {
      const comments = await fetchCalificacionesServicio(item.id);
      const puntuacion = calculateAverageScore(comments);
      return { ...item, puntuacion };
    })
  );
};

/**
 * uids_categoria del cuerpo: undefined si no llega (sin filtro de grupo),
 * la lista limpia (0 a 30 textos, sin repetidos) o null si no es válida.
 */
const listaDeCategorias = (v) => {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > 30 || !v.every((x) => typeof x === "string")) return null;
  return [...new Set(v.map((x) => x.trim()).filter(Boolean))];
};

const getServiciosPaginados = async (req, res) => {
  try {
    const {
      pageIndex = 1,
      pageSize = 10,
      filter: filterNombre = "",
      uid_categoria,
      uids_categoria,
      modalidad: filtroModalidad,
      id,
      latitude,
      longitude,
    } = req.body || {};
    const negocio = require("./perfilNegocio");

    const page = Math.max(1, parseInt(pageIndex, 10) || 1);
    const size = Math.max(1, Math.min(100, parseInt(pageSize, 10) || 10));

    // Filtro por grupo (app 1.4.15+): lista de categorías. Una lista vacía es
    // un grupo sin categorías: no hay servicios (no se quita el filtro).
    const grupoCategorias = listaDeCategorias(uids_categoria);
    if (grupoCategorias === null) {
      return res.status(400).send("uids_categoria debe ser una lista de hasta 30 textos.");
    }
    if (grupoCategorias && grupoCategorias.length === 0) {
      return res.status(200).json({ data: [], totalCount: 0, pageIndex: page, pageSize: size });
    }
    const filterStr =
      typeof filterNombre === "string" ? filterNombre.trim().toLowerCase() : "";

    const userLat = latitude != null ? Number(latitude) : NaN;
    const userLng = longitude != null ? Number(longitude) : NaN;
    const sortByDistance = !Number.isNaN(userLat) && !Number.isNaN(userLng);

    let query = db.collection("Servicios").where("estatus", "==", true);

    if (grupoCategorias) {
      query = query.where("uid_categoria", "in", grupoCategorias);
    } else if (uid_categoria && typeof uid_categoria === "string" && uid_categoria.trim() !== "") {
      query = query.where("uid_categoria", "==", uid_categoria);
    }

    const serviciosSnapshot = await query.get();

    // Extraer uid_taller únicos para batch get (evita N+1)
    const uidTalleresUnicos = new Set();
    const serviciosPorTaller = new Map();
    for (const servicioDoc of serviciosSnapshot.docs) {
      const data = servicioDoc.data();
      const uidTaller = data.uid_taller;
      if (uidTaller && typeof uidTaller === "string" && uidTaller.trim() !== "") {
        uidTalleresUnicos.add(uidTaller);
        if (!serviciosPorTaller.has(uidTaller)) {
          serviciosPorTaller.set(uidTaller, []);
        }
        serviciosPorTaller.get(uidTaller).push({ doc: servicioDoc, data });
      } else {
        console.warn(`UID de taller no válido para el servicio ${servicioDoc.id}`);
      }
    }

    // Batch get de Usuarios (máx 30 por query en Firestore)
    const IN_LIMIT = 30;
    const uids = Array.from(uidTalleresUnicos);
    const talleresMap = new Map();
    for (let i = 0; i < uids.length; i += IN_LIMIT) {
      const chunk = uids.slice(i, i + IN_LIMIT);
      const talleresRef = db.collection("Usuarios");
      const snapshot = await talleresRef
        .where(admin.firestore.FieldPath.documentId(), "in", chunk)
        .where("subscripcion_actual.status", "==", "Aprobado")
        .get();
      snapshot.docs.forEach((d) => talleresMap.set(d.id, d.data()));
    }

    // Construir lista solo con talleres aprobados
    const serviciosConTalleres = [];
    for (const [uidTaller, talleres] of serviciosPorTaller) {
      const tallerData = talleresMap.get(uidTaller);
      if (!tallerData) {
        talleres.forEach(({ doc }) =>
          console.warn(`Taller no encontrado para el servicio ${doc.id}. Servicio excluido.`)
        );
        continue;
      }
      if (tallerData.status !== "Aprobado") {
        talleres.forEach(({ doc }) =>
          console.warn(
            `Taller ${uidTaller} no está aprobado para el servicio ${doc.id}. Servicio excluido.`
          )
        );
        continue;
      }
      for (const { doc: servicioDoc, data: servicioData } of talleres) {
        // Filtro del conductor: en un local o a domicilio.
        if (!negocio.coincideModalidad(filtroModalidad, servicioData, tallerData)) continue;
        servicioData.uid_servicio = servicioDoc.id;
        const item = {
          id: servicioDoc.id,
          ...servicioData,
          modalidad: negocio.modalidadDeServicio(servicioData),
          taller: tallerPublico(tallerData),
        };

        if (sortByDistance) {
          const { lat: tLat, lng: tLng } = getLatLngFromUbicacion(tallerData?.ubicacion);
          if (!Number.isNaN(tLat) && !Number.isNaN(tLng)) {
            const km = getDistanceKm(userLat, userLng, tLat, tLng);
            // A domicilio: solo si el conductor está dentro de lo que recorre.
            if (filtroModalidad === "domicilio" && !(km <= Number(tallerData.alcance_km || 0))) continue;
            // Un negocio solo a domicilio no publica su base: distancia aproximada.
            item._distanceKm = negocio.distanciaPublica(km, tallerData);
          } else {
            item._distanceKm = Infinity;
          }
        }

        serviciosConTalleres.push(item);
      }
    }

    // 1) Ordenar TODA la data por distancia: más cercano primero; sin ubicación al final
    if (sortByDistance && serviciosConTalleres.length > 0) {
      serviciosConTalleres.sort((a, b) => {
        const distA = a._distanceKm ?? Infinity;
        const distB = b._distanceKm ?? Infinity;
        return distA - distB;
      });
    }

    // 2) Filtro por nombre_servicio (like) sobre la lista ya ordenada
    let listado = serviciosConTalleres;
    if (filterStr.length > 0) {
      listado = listado.filter((s) => {
        const nombre =
          (s.nombre_servicio && String(s.nombre_servicio).toLowerCase()) || "";
        return nombre.includes(filterStr);
      });
    }

    const totalCount = listado.length;
    const from = (page - 1) * size;
    const paginated = listado.slice(from, from + size);
    const data = await enriquecerServiciosConPuntuacion(paginated);

    res.status(200).json({
      data,
      totalCount,
      pageIndex: page,
      pageSize: size,
    });
  } catch (error) {
    console.error("Error obteniendo servicios paginados:", error);
    res.status(500).send("Error obteniendo servicios paginados.");
  }
};

const saveContactService = async (req, res) => {
  try {
    const {
      id,
      nombre_servicio,
      precio,
      taller,
      uid_servicio,
      uid_taller,
      usuario_id,
      usuario_nombre,
      usuario_email,
      type,
    } = req.body || {};

    if (
      !id ||
      !nombre_servicio ||
      !precio ||
      !taller ||
      !uid_taller ||
      !usuario_id
    ) {
      return res.status(400).json({
        error: "Faltan campos obligatorios en el body de la solicitud.",
      });
    }

    const serviceData = {
      id,
      nombre_servicio,
      precio,
      taller,
      uid_servicio: uid_servicio || null,
      uid_taller,
      usuario: {
        id: usuario_id,
        nombre: usuario_nombre,
        email: usuario_email,
      },
      type: type || null,
      fecha_creacion: admin.firestore.FieldValue.serverTimestamp(),
    };

    await db.collection("servicesContact").add(serviceData);

    return res
      .status(200)
      .json({ message: "Servicio guardado exitosamente.", serviceData });
  } catch (error) {
    console.error("Error al guardar el servicio:", error);
    return res.status(500).json({ error: "Error interno del servidor." });
  }
};

const getServicesContact = async (req, res) => {
  try {
    // El personal ve todos los contactos. Cualquier otra persona, solo los
    // suyos (antes la app descargaba los de todos y filtraba en el teléfono).
    // Sin sesión no se devuelve nada: la app muestra el historial vacío hasta
    // que la persona vuelva a iniciar sesión.
    let consulta = db.collection("servicesContact");
    if (!esStaff(req.sesion)) {
      const uids = [req.sesion?.uid, req.sesion?.uidAuth]
        .filter((v) => typeof v === "string" && v.trim() !== "");
      if (uids.length === 0) {
        return res.status(200).json([]);
      }
      consulta = consulta.where("usuario.id", "in", [...new Set(uids)]);
    }
    const serviciosContactSnapshot = await consulta.get();

    // Transformar el snapshot en un array de objetos con los datos de los documentos
    const serviciosContact = await Promise.all(
      serviciosContactSnapshot.docs.map(async (doc) => {
        const servicioContactData = doc.data();
        const { uid_servicio } = servicioContactData;

        // Buscar el servicio correspondiente en la colección "Servicios".
        // Se valida uid_servicio para evitar que un valor null/undefined/""
        // lance una excepción en .doc() y tumbe todo el Promise.all (500).
        let servicioData = null;
        if (
          uid_servicio &&
          typeof uid_servicio === "string" &&
          uid_servicio.trim() !== ""
        ) {
          const servicioDoc = await db
            .collection("Servicios")
            .doc(uid_servicio)
            .get();
          servicioData = servicioDoc.exists ? servicioDoc.data() : null;
        }

        return {
          id: doc.id, // ID del documento en "servicesContact"
          ...servicioContactData, // Datos de "servicesContact"
          servicio: servicioData, // Datos del servicio asociado
        };
      })
    );

    // Fuera los contactos de negocios que ya no existen o están dados de
    // baja (depuración del 20 nov 2026): el conductor no debe verlos en su
    // historial. Solo se ocultan; los documentos siguen en servicesContact.
    const normalizar = (v) =>
      String(v ?? "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const tallerDe = (c) =>
      String(c.uid_taller || c.taller_uid || c.servicio?.uid_taller || "").trim();
    const uidsTaller = [...new Set(serviciosContact.map(tallerDe).filter(Boolean))];
    const activos = new Set();
    for (let i = 0; i < uidsTaller.length; i += 300) {
      const refs = uidsTaller.slice(i, i + 300).map((u) => db.collection("Usuarios").doc(u));
      const docs = await db.getAll(...refs);
      docs.forEach((d) => {
        const x = d.exists ? d.data() || {} : null;
        if (x && normalizar(x.typeUser) === "taller" && normalizar(x.status) !== "eliminado") {
          activos.add(d.id);
        }
      });
    }
    const visibles = serviciosContact.filter((c) => {
      const uid = tallerDe(c);
      return uid === "" || activos.has(uid);
    });

    // Enviar los datos como respuesta
    res.status(200).json(visibles);
  } catch (error) {
    console.error("Error obteniendo servicios y detalles:", error);
    res.status(500).send("Error obteniendo servicios y detalles.");
  }
};

const getServicesCategories = async (req, res) => {
  try {
    // Obtener la categoría enviada en el request
    const { uid_categoria, id } = req.body; // O req.body dependiendo del método HTTP

    if (!uid_categoria) {
      return res.status(400).send("Por favor, proporciona una categoría.");
    }

    // Consultar los documentos que coincidan con la categoría
    const serviciosSnapshot = await db
      .collection("Servicios")
      .where("uid_categoria", "==", uid_categoria)
      .where("uid_servicio", "!=", id == undefined ? '' : id)
      .where("estatus", "==", true) // Solo servicios habilitados
      .get();

    // Crear un array para almacenar los servicios válidos con talleres aprobados
    const serviciosValidos = [];

    // Iterar sobre los servicios y validar los talleres asociados
    for (const servicioDoc of serviciosSnapshot.docs) {
      const servicioData = servicioDoc.data();

      // Agregar el uid del servicio al objeto de datos
      servicioData.uid_servicio = servicioDoc.id;

      // Obtener el UID del taller del servicio
      const uidTaller = servicioData.uid_taller;

      // Validar que uid_taller exista y sea una cadena válida
      if (
        uidTaller &&
        typeof uidTaller === "string" &&
        uidTaller.trim() !== ""
      ) {
        // Obtener el taller asociado al servicio usando el uid_taller
        const tallerSnapshot = await db
          .collection("Usuarios")
          .doc(uidTaller)
          .get();

        // Solo agregar el servicio si el taller existe y está aprobado
        if (tallerSnapshot.exists) {
          const tallerData = tallerSnapshot.data();
          
          // Verificar que el taller esté aprobado
          if (tallerData.status === "Aprobado") {
            // Agregar el servicio a la lista de servicios válidos
            serviciosValidos.push({
              id: servicioDoc.id,
              ...servicioData,
            });
          } else {
            console.warn(
              `Taller ${uidTaller} no está aprobado para el servicio ${servicioDoc.id}. Servicio excluido.`
            );
          }
        } else {
          console.warn(
            `Taller no encontrado para el servicio ${servicioDoc.id}. Servicio excluido.`
          );
        }
      } else {
        console.warn(
          `UID de taller no válido para el servicio ${servicioDoc.id}`
        );
      }
    }

    // Si no hay servicios válidos, devolver un arreglo vacío
    if (serviciosValidos.length === 0) {
      return res.status(200).json([]);
    }

    // Obtener 3 servicios aleatorios de los servicios válidos
    const serviciosAleatorios = serviciosValidos
      .sort(() => Math.random() - 0.5) // Ordenar aleatoriamente
      .slice(0, 3); // Tomar los primeros 3 elementos

    // Enviar los datos como respuesta
    res.status(200).json(serviciosAleatorios);
  } catch (error) {
    console.error("Error obteniendo servicios por categoría:", error);
    res.status(500).send("Error obteniendo servicios por categoría.");
  }
};

const getSubscriptionsById = async (req, res) => {
  try {
    // Obtener la categoría enviada en el request
    const { uid } = req.body; // O req.body dependiendo del método HTTP

    // Consultar los documentos que coincidan con la categoría
    const subscripcionesSnapchot = await db
      .collection("Subscripciones")
      .where("taller_uid", "==", uid)
      .get();

    // Transformar el snapshot en un array de objetos con los datos de los documentos
    const subscripciones = subscripcionesSnapchot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    // Si no hay subscripciones, devolver un arreglo vacío
    if (subscripciones.length === 0) {
      return res.status(200).json([]);
    }

    // Obtener 3 subscripciones aleatorios
    const subscripcionesAleatorios = subscripciones
      .sort(() => Math.random() - 0.5) // Ordenar aleatoriamente
      .slice(0, 3); // Tomar los primeros 3 elementos

    // Enviar los datos como respuesta
    res.status(200).json(subscripcionesAleatorios);
  } catch (error) {
    console.error("Error obteniendo subscripciones por id:", error);
    res.status(500).send("Error obteniendo subscripciones por id.");
  }
};

const getProductsByCategory = async (req, res) => {
  try {
    const { uid_categoria, uids_categoria } = req.body || {};

    // Por grupo (app 1.4.15+) o por una categoría (apps anteriores).
    const grupoCategorias = listaDeCategorias(uids_categoria);
    if (grupoCategorias === null) {
      return res.status(400).json({ error: "uids_categoria debe ser una lista de hasta 30 textos." });
    }
    if (grupoCategorias && grupoCategorias.length === 0) return res.status(200).json([]);
    if (!grupoCategorias && (!uid_categoria || typeof uid_categoria !== "string" || uid_categoria.trim() === "")) {
      return res.status(200).json([]);
    }

    // 1️⃣ Consulta de productos por categoría
    const querySnapshot = await db
      .collection("Servicios")
      .where("uid_categoria", grupoCategorias ? "in" : "==", grupoCategorias || uid_categoria.trim())
      .where("estatus", "==", true)
      .get();

    if (querySnapshot.empty) {
      return res.status(200).json([]);
      // return res.status(201).json({
      //   error: "No se encontraron productos para esta categoría.",
      // });
    }

    // 2️⃣ Obtener productos y recopilar IDs de taller
    const products = querySnapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
    }));

    const tallerIds = [...new Set(products.map(p => p.uid_taller))]; // evita duplicados

    // 3️⃣ Traer solo talleres aprobados que estén en esos IDs
    //    Firestore admite como máximo 30 valores en "in": se pide por tandas.
    //    (Antes, con más de 30 talleres, la consulta fallaba y la lista salía vacía.)
    const talleresMap = {};
    const tallerDatos = {};
    for (let i = 0; i < tallerIds.length; i += 30) {
      const talleresSnapshot = await db
        .collection("Usuarios")
        .where("status", "==", "Aprobado")
        .where("typeUser", "==", "Taller")
        .where("uid", "in", tallerIds.slice(i, i + 30))
        .get();
      talleresSnapshot.forEach(doc => {
        // Ruta pública: sin token de notificaciones ni otros campos privados.
        talleresMap[doc.data().uid] = { id: doc.id, ...limpiarUsuarioPublico(doc.data(), req.sesion, doc.id) };
        tallerDatos[doc.data().uid] = doc.data();
      });
    }

    // 4️⃣ Combinar producto con taller y filtrar solo productos con talleres aprobados
    // Solo lo que el negocio presta hoy (en su local o a domicilio).
    const disponible = (p) => require("./perfilNegocio").servicioDisponible(p, tallerDatos[p.uid_taller]);
    const productsWithTaller = products
      .filter((p) => !tallerDatos[p.uid_taller] || disponible(p))
      .map(product => ({
        ...product,
        taller: talleresMap[product.uid_taller] || null,
      }))
      .filter(product => {
        // Solo incluir productos que tengan un taller aprobado asociado
        if (product.taller === null) {
          console.warn(
            `Producto ${product.id} excluido: taller ${product.uid_taller} no encontrado o no aprobado.`
          );
          return false;
        }
        return true;
      });

    return res.status(200).json(productsWithTaller);

  } catch (error) {
    return res.status(200).json([]);
    // console.error("Error al obtener productos:", error);
    // return res.status(500).json({ error: "Error al obtener productos" });
  }
};


const getCommentsByService = async (req, res) => {
  try {
    const { uid_service } = req.body;

    // Validar que uid_service esté definido y sea un string no vacío
    if (!uid_service || typeof uid_service !== "string" || uid_service.trim() === "") {
      return res.status(400).json({
        error: "uid_service es requerido y debe ser un string no vacío.",
      });
    }

    // Consultar el documento del servicio directamente por su ID
    const serviceDoc = await db.collection("Servicios").doc(uid_service).get();

    // Verificar si el documento existe
    if (!serviceDoc.exists) {
      return res
        .status(404)
        .json({ error: "No se encontró un servicio con este ID." });
    }

    // Obtener la subcolección "calificaciones"
    const commentsSnapshot = await db
      .collection("Servicios")
      .doc(uid_service)
      .collection("calificaciones") // Nombre de la subcolección
      .get();

    if (commentsSnapshot.empty) {
      return res.status(200).json([]);
    }

    // Lectura pública: sin el correo ni otros datos privados del autor.
    const comments = commentsSnapshot.docs.map(resenaPublica);

    // Responder con los comentarios encontrados
    return res.status(200).json(comments);
  } catch (error) {
    console.error("Error al obtener comentarios:", error);
    return res.status(500).json({ error: "Error al obtener comentarios" });
  }
};


const getCommentsByTaller = async (req, res) => {
  try {
    const { uid_taller } = req.body;

    if (!uid_taller || typeof uid_taller !== "string" || uid_taller.trim() === "") {
      return res.status(400).json({
        error: "uid_taller es requerido y debe ser un string no vacío.",
      });
    }

    const tallerDoc = await db.collection("Usuarios").doc(uid_taller).get();

    if (!tallerDoc.exists) {
      return res
        .status(404)
        .json({ error: "No se encontró un taller con este ID en Usuarios." });
    }

    const commentsSnapshot = await db
      .collection("Usuarios")
      .doc(uid_taller)
      .collection("calificaciones")
      .get();

    if (commentsSnapshot.empty) {
      return res.status(200).json([]);
    }

    // Lectura pública: sin el correo ni otros datos privados del autor.
    const comments = commentsSnapshot.docs.map(resenaPublica);

    return res.status(200).json(comments);
  } catch (error) {
    console.error("Error al obtener calificaciones del taller:", error);
    return res.status(500).json({ error: "Error al obtener calificaciones del taller" });
  }
};

const addCommentToService = async (req, res) => {
  try {
    const {
      uid_service, // Este será el ID del documento
      comentario,
      puntuacion,
      nombre_taller,
      uid_taller,
      usuario, // Mantén `usuario` como un objeto completo
      etiquetas_rapidas,
    } = req.body;

    // Validar que el objeto `usuario` y el campo `userId` existan
    if (!usuario || !usuario.uid) {
      return res.status(400).json({
        error: 'El objeto "usuario" con el campo "userId" es obligatorio.',
      });
    }
    if (!uid_service || typeof uid_service !== "string") {
      return res.status(400).json({ error: '"uid_service" es obligatorio.' });
    }
    const errorNota = errorPuntuacion(puntuacion);
    if (errorNota) return res.status(400).json({ error: errorNota });

    const etiquetasNormalizadas = Array.isArray(etiquetas_rapidas)
      ? etiquetas_rapidas
          .filter((t) => typeof t === "string" && t.trim() !== "")
          .map((t) => t.trim())
          .slice(0, 20)
      : [];

    // Referencia al documento del servicio por su ID
    const serviceRef = db.collection("Servicios").doc(uid_service);
    const serviceDoc = await serviceRef.get();

    if (!serviceDoc.exists) {
      return res
        .status(404)
        .json({ error: "No se encontró un servicio con este ID de documento." });
    }

    // El taller es el del servicio, nunca el que diga el body (si no, se
    // podría atribuir la reseña a otro taller o saltarse la autorreseña).
    const servicio = serviceDoc.data() || {};
    const tallerDelServicio = String(servicio.uid_taller || "").trim();
    if (!tallerDelServicio) {
      return res.status(409).json({ error: "Este servicio no tiene taller asignado." });
    }
    const autor = await autorDeResena(req, res, usuario, tallerDelServicio);
    if (!autor) return;

    // Crear un nuevo comentario en la subcolección "calificaciones"
    const newComment = {
      comentario: typeof comentario === "string" ? comentario.slice(0, 2000) : "",
      puntuacion: Number(puntuacion),
      nombre_taller: servicio.taller || nombre_taller || "",
      uid_taller: tallerDelServicio,
      usuario: autor.usuario,
      etiquetas_rapidas: etiquetasNormalizadas,
      fecha_creacion: new Date(), // Fecha de creación
    };

    await serviceRef.collection("calificaciones").add(newComment);

    // Responder con éxito
    return res.status(201).json({
      message: "Comentario agregado exitosamente.",
      comment: { ...newComment, usuario: autorPublicoDe(newComment.usuario) },
    });
  } catch (error) {
    console.error("Error al agregar comentario:", error);
    return res.status(500).json({ error: "Error al agregar comentario." });
  }
};


/* ─── Agrega calificación de un taller al documento del usuario taller ──── */
const addCommentToTaller = async (req, res) => {
  try {
    const {
      uid_taller,
      comentario,
      puntuacion,
      nombre_taller,
      usuario,
      etiquetas_rapidas,
    } = req.body;

    if (!uid_taller) {
      return res.status(400).json({ error: '"uid_taller" es obligatorio.' });
    }
    if (!usuario || !usuario.uid) {
      return res.status(400).json({
        error: 'El objeto "usuario" con el campo "uid" es obligatorio.',
      });
    }
    const errorNota = errorPuntuacion(puntuacion);
    if (errorNota) return res.status(400).json({ error: errorNota });

    const etiquetasNormalizadas = Array.isArray(etiquetas_rapidas)
      ? etiquetas_rapidas
          .filter((t) => typeof t === "string" && t.trim() !== "")
          .map((t) => t.trim())
          .slice(0, 20)
      : [];

    // Referencia al documento del taller en la colección Usuarios
    const tallerRef = db.collection("Usuarios").doc(uid_taller);
    const tallerDoc = await tallerRef.get();

    if (!tallerDoc.exists) {
      return res
        .status(404)
        .json({ error: "No se encontró un taller con este ID en Usuarios." });
    }

    const taller = tallerDoc.data() || {};
    if (String(taller.typeUser || "").trim().toLowerCase() !== "taller") {
      return res.status(404).json({ error: "No se encontró un taller con este ID en Usuarios." });
    }
    const autor = await autorDeResena(req, res, usuario, uid_taller);
    if (!autor) return;

    const newComment = {
      comentario:        typeof comentario === "string" ? comentario.slice(0, 2000) : "",
      puntuacion:        Number(puntuacion),
      nombre_taller:     taller.nombre || nombre_taller || "",
      uid_taller,
      usuario:           autor.usuario,
      etiquetas_rapidas: etiquetasNormalizadas,
      fecha_creacion:    new Date(),
    };

    // Guardar en Usuarios/{uid_taller}/calificaciones
    await tallerRef.collection("calificaciones").add(newComment);

    return res.status(201).json({
      message: "Calificación del taller agregada exitosamente.",
      comment: { ...newComment, usuario: autorPublicoDe(newComment.usuario) },
    });
  } catch (error) {
    console.error("addCommentToTaller error:", error);
    return res.status(500).json({ error: "Error interno del servidor." });
  }
};

const validatePhone = async (req, res) => {
  try {
    const { phone, uid } = req.body;

    // Verificar que se proporcionen los parámetros necesarios
    if (!phone) {
      return res
        .status(400)
        .send({ message: "El número de teléfono es obligatorio." });
    }

    // Buscar el número de teléfono en la colección "Usuarios"
    const snapshot = await db
      .collection("Usuarios")
      .where("phone", "==", phone)
      .get();

    if (!snapshot.empty) {
      const phoneExists = snapshot.docs.some((doc) => doc.id !== uid);

      if (phoneExists) {
        return res.status(409).send({
          message: "El número de teléfono ya está registrado.",
          valid: false,
        });
      }
    }

    // Si no hay conflictos, devolver que el número es válido
    return res.status(200).send({
      message: "El número de teléfono es válido.",
      valid: true,
    });
  } catch (error) {
    console.error("Error al validar el número de teléfono:", error);
    res.status(500).send({
      message: "Error al validar el número de teléfono.",
      error: error.message,
    });
  }
};

const validateEmail = async (req, res) => {
  try {
    const { email, uid } = req.body;

    // Verificar que se proporcionen los parámetros necesarios
    if (!email) {
      return res
        .status(400)
        .send({ message: "El correo electrónico es obligatorio." });
    }

    // Buscar el número de teléfono en la colección "Usuarios"
    const snapshot = await db
      .collection("Usuarios")
      .where("email", "==", email)
      .get();

    if (!snapshot.empty) {
      const phoneExists = snapshot.docs.some((doc) => doc.id !== uid);

      if (phoneExists) {
        return res.status(409).send({
          message: "El correo electrónico ya está registrado.",
          valid: false,
        });
      }
    }

    // Si no hay conflictos, devolver que el número es válido
    return res.status(200).send({
      message: "El correo electrónico es válido.",
      valid: true,
    });
  } catch (error) {
    console.error("Error al validar el correo electrónico:", error);
    res.status(500).send({
      message: "Error al validar el correo electrónico.",
      error: error.message,
    });
  }
};

/* ─── Aviso push al taller cuando un conductor lo contacta ─────────────────
 * Reemplaza el sendNotification con token desde la app: el token del taller
 * ya no sale del servidor. Requiere sesión (middlewares/auth.js).
 *
 * Para que nadie pueda llenar de avisos a un taller: la misma persona avisa
 * al mismo taller una vez cada 10 minutos, y un taller recibe como mucho 20
 * avisos de contacto por hora entre todos. Pasado el límite se responde bien
 * (la app ya abrió WhatsApp) pero no sale otro aviso. Los contadores viven en
 * memoria: la API corre en un solo proceso. */
const CONTACTO_MISMA_PERSONA_MS = 10 * 60 * 1000;
const CONTACTO_TALLER_MS = 60 * 60 * 1000;
const CONTACTO_TALLER_MAX = 20;
const contactoPorPar = new Map(); // "quien|taller" → último aviso (ms)
const contactoPorTaller = new Map(); // taller → [ms de cada aviso de la última hora]

/** true si este aviso se puede mandar (y lo apunta). `ahora` en ms. */
const contactoPermitido = (quien, taller, ahora = Date.now()) => {
  const par = `${quien}|${taller}`;
  const ultimo = contactoPorPar.get(par);
  if (ultimo != null && ahora - ultimo < CONTACTO_MISMA_PERSONA_MS) return false;
  const recientes = (contactoPorTaller.get(taller) || []).filter((t) => ahora - t < CONTACTO_TALLER_MS);
  if (recientes.length >= CONTACTO_TALLER_MAX) {
    contactoPorTaller.set(taller, recientes);
    return false;
  }
  recientes.push(ahora);
  contactoPorTaller.set(taller, recientes);
  contactoPorPar.set(par, ahora);
  // Limpieza: los mapas no crecen sin fin.
  if (contactoPorPar.size > 5000) {
    for (const [k, t] of contactoPorPar) if (ahora - t >= CONTACTO_MISMA_PERSONA_MS) contactoPorPar.delete(k);
  }
  return true;
};
const reiniciarLimiteContacto = () => { contactoPorPar.clear(); contactoPorTaller.clear(); };

async function notificarContactoTaller(req, res) {
  try {
    const { uid_taller, nombre_servicio } = req.body || {};
    if (!uid_taller || typeof uid_taller !== "string") return res.status(400).json({ error: "uid_taller es obligatorio." });
    const taller = uid_taller.trim();
    const d = await db.collection("Usuarios").doc(taller).get();
    const ficha = d.exists ? d.data() || {} : {};
    const token = ficha.typeUser === "Taller" ? ficha.token : null;
    if (!token) return res.status(200).json({ enviado: false });
    const quien = (req.sesion && (req.sesion.uidAuth || req.sesion.uid)) || "sin-sesion";
    if (!contactoPermitido(quien, taller)) return res.status(200).json({ enviado: false, limitado: true });
    // El nombre del servicio solo se usa si de verdad es un servicio de ese
    // taller: así no se puede escribir un texto cualquiera en el aviso.
    let servicio = "";
    const pedido = typeof nombre_servicio === "string" ? nombre_servicio.trim().slice(0, 80) : "";
    if (pedido) {
      try {
        const s = await db.collection("Servicios").where("uid_taller", "==", taller).where("nombre_servicio", "==", pedido).limit(1).get();
        if (!s.empty) servicio = pedido;
      } catch (e) {
        servicio = "";
      }
    }
    await admin.messaging().send({
      token,
      notification: {
        title: "Contacto de Usuario",
        body: servicio
          ? `Hola, un usuario está interesado en contactarte para el servicio de ${servicio}.`
          : "Hola, un usuario está interesado en contactarte.",
      },
      data: { secretCode: "Usuario contacta a taller" },
    });
    return res.status(200).json({ enviado: true });
  } catch (error) {
    console.error("[notificarContactoTaller]", error.message);
    return res.status(200).json({ enviado: false });
  }
}

module.exports = {
  notificarContactoTaller,
  contactoPermitido,
  reiniciarLimiteContacto,
  getSubscriptionsById,
  getServicios,
  getServicesCategories,
  getServiciosPaginados,
  saveContactService,
  getServicesContact,
  getProductsByCategory,
  getCommentsByService,
  getCommentsByTaller,
  addCommentToService,
  addCommentToTaller,
  validatePhone,
  validateEmail,
  savePerfilView,
  saveServiceContactView,
};

/* ─── Registra una visita al perfil de un taller ─────────────────────────── */
async function savePerfilView(req, res) {
  try {
    const { id, nombre_taller, uid_taller, usuario } = req.body || {};

    if (!uid_taller) {
      return res.status(400).json({ error: "uid_taller es obligatorio." });
    }

    const docData = {
      nombre_taller: nombre_taller || null,
      uid_taller,
      usuario: {
        id:     usuario?.id     || null,
        email:  usuario?.email  || null,
        nombre: usuario?.nombre || null,
      },
      fecha_creacion: admin.firestore.FieldValue.serverTimestamp(),
    };

    await db.collection("perfilViews").add(docData);

    return res.status(200).json({ message: "Vista registrada.", data: docData });
  } catch (error) {
    console.error("[savePerfilView] Error:", error);
    return res.status(500).json({ error: "Error interno del servidor." });
  }
}

/* ─── Registra un contacto de botón (Llamada / Whatsapp / Contactar) ─────── */
async function saveServiceContactView(req, res) {
  try {
    const { nombre_taller, uid_taller, usuario, type } = req.body || {};

    if (!uid_taller) {
      return res.status(400).json({ error: "uid_taller es obligatorio." });
    }

    const docData = {
      nombre_taller: nombre_taller || null,
      uid_taller,
      usuario: {
        id:     usuario?.id     || null,
        email:  usuario?.email  || null,
        nombre: usuario?.nombre || null,
      },
      fecha_creacion: admin.firestore.FieldValue.serverTimestamp(),
      type: type || null,
    };

    await db.collection("servicesContact").add(docData);

    return res.status(200).json({ message: "Contacto registrado.", data: docData });
  } catch (error) {
    console.error("[saveServiceContactView] Error:", error);
    return res.status(500).json({ error: "Error interno del servidor." });
  }
}
