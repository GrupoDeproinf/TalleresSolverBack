const admin = require("firebase-admin");
const { decidirAvisoMantenimiento } = require("../utils/avisosMantenimiento");
const { db, bucket } = require("../firebase");
const { subirArchivoPrivado, esRutaSensible } = require("./archivosPrivados");
const { limpiarUsuarioPublico, esStaff } = require("../middlewares/auth");
const {
  CAMPOS_PERFIL_TALLER,
  CAMPOS_DOCUMENTOS_TALLER,
  CAMPOS_PREFERENCIAS,
  soloPermitidos,
  fotoPropiaParaBorrar,
  esCuentaAjena,
} = require("./camposUsuario");
const { validarDocumentoRif } = require("./rifDocumento");
const { estadoCupo, sincronizarCupo, totalDelPlan, mensajeSinCupo } = require("./cupoServicios");

// Req. 003: compara el documento RIF con el RIF declarado. Nunca lanza ni
// bloquea: si algo falla queda "no_legible" y lo revisa el certificador.
const verificarRifSeguro = async ({ base64, rif, nombre, conDomicilio = false }) => {
  try {
    const r = await validarDocumentoRif({ base64, rif, nombre, conDomicilio });
    return { ...r, revisadoEn: new Date() };
  } catch (error) {
    console.error("verificarRifSeguro:", error && error.message);
    return {
      estado: "no_legible",
      metodo: null,
      mensaje: "No pudimos revisar el documento automáticamente.",
      revisadoEn: new Date(),
    };
  }
};

// Consulta previa desde la app o el panel, antes de enviar el registro.
// Body: { rif, nombre, documento (base64, con o sin prefijo data:), domicilio? }
// Con `domicilio: true` (app 1.4.8+) también devuelve la dirección y el estado
// del comprobante, para llenarlos en el registro.
const validarRifDocumento = async (req, res) => {
  const { rif, nombre, documento, domicilio } = req.body || {};
  if (!documento || !String(documento).trim()) {
    return res.status(400).send({ message: "Falta el documento a revisar." });
  }
  const { revisadoEn, ...resultado } = await verificarRifSeguro({
    base64: documento,
    rif,
    nombre,
    conDomicilio: domicilio === true,
  });
  return res.status(200).send(resultado);
};
const { Buffer } = require('buffer');

const { getAuth, signInWithEmailAndPassword } = require("firebase/auth");
const { getFirestore, GeoPoint } = require("firebase-admin/firestore");
const { app } = require("../../firebaseConfig"); // Asegúrate de la ruta correcta


const sendEmail = async (email, html, subject) => {
  try {
    const axios = require("axios");

    if (!email || !html) {
      throw new Error("Email, HTML y nombre son requeridos");
    }

    const data = JSON.stringify({
      sender: {
        name: "Solvers, C.A.",
        email: "info@solversapp.com",
      },
      to: [
        {
          email: email,
        },
      ],
      htmlContent: html,
      subject: subject,
      headers: {
        "X-Mailin-track": "0",        // Desactiva todo el tracking
        "X-Mailin-track-clicks": "0", // Desactiva solo clicks
      }
    });

    const config = {
      method: "post",
      maxBodyLength: Infinity,
      url: "https://api.brevo.com/v3/smtp/email",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "api-key": process.env.BREVO_API_KEY,
      },
      data: data,
    };

    const response = await axios.request(config);
    console.log("Email enviado exitosamente:", response.data);

    return {
      success: true,
      message: "Email enviado exitosamente",
      data: response.data,
    };
  } catch (error) {
    console.error("Error al enviar el email:", error);
    throw new Error(`Error al enviar el email: ${error.message}`);
  }
};


// Inicializar Firebase Auth y Firestore
const auth = getAuth(app); // Obtener la instancia de autenticación
// const db = getFirestore(); // Inicializar Firestore


const getUsuarios = async (req, res) => {
  try {
    const result = await db.collection("Usuarios").get();

    if (result.empty) {
      return res.status(404).send("No se encontraron usuarios");
    }

    const usuarios = result.docs.map((doc) => doc.data());

    res.send(usuarios);
  } catch (error) {
    console.error("Error al obtener usuarios:", error); // Muestra el error en la consola del servidor
    res.status(500).send(`Error al obtener usuarios: ${error.message}`); // Muestra el mensaje del error
  }
};

const getNotificaciones = async (req, res) => {
  try {
    const result = await db.collection("Notificaciones").get();

    if (result.empty) {
      return res.status(200).json([]);
    }

    const notificaciones = result.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    return res.status(200).json(notificaciones);
  } catch (error) {
    console.error("Error al obtener notificaciones:", error);
    return res.status(500).send(`Error al obtener notificaciones: ${error.message}`);
  }
};

/** Solo sobrescribe claves presentes en incoming con valor !== undefined; el resto se conserva de existing. */
const mergeUsuarioNotificacionItem = (existing, incoming) => {
  const out = { ...(existing && typeof existing === "object" ? existing : {}) };
  if (!incoming || typeof incoming !== "object") return out;
  for (const key of Object.keys(incoming)) {
    if (incoming[key] !== undefined) {
      out[key] = incoming[key];
    }
  }
  return out;
};

const saveUpdateNotificationUser = async (req, res) => {
  try {
    const { uiduser, uidvehicle, notificaciones } = req.body || {};

    if (!uiduser || typeof uiduser !== "string" || uiduser.trim() === "") {
      return res.status(400).json({ error: "uiduser es requerido." });
    }
    if (!uidvehicle || typeof uidvehicle !== "string" || uidvehicle.trim() === "") {
      return res.status(400).json({ error: "uidvehicle es requerido." });
    }
    if (!Array.isArray(notificaciones)) {
      return res.status(400).json({ error: "notificaciones debe ser un arreglo." });
    }

    const userRef = db.collection("Usuarios").doc(uiduser.trim());
    const userSnap = await userRef.get();

    if (!userSnap.exists) {
      return res.status(404).json({ error: "Usuario no encontrado." });
    }

    const userData = userSnap.data() || {};
    const current = Array.isArray(userData.notificacionesVehiculos)
      ? userData.notificacionesVehiculos
      : [];

    const vehicleId = uidvehicle.trim();
    const idx = current.findIndex(
      (item) => item && typeof item === "object" && item.uidvehicle === vehicleId
    );

    const vehicleConfig =
      idx >= 0 && current[idx] && typeof current[idx] === "object"
        ? current[idx]
        : null;

    const currentNotificaciones = Array.isArray(vehicleConfig?.notificaciones)
      ? [...vehicleConfig.notificaciones]
      : [];

    const mergedNotificaciones = [...currentNotificaciones];
    for (const inc of notificaciones) {
      if (!inc || typeof inc !== "object") {
        return res.status(400).json({ error: "Cada elemento de notificaciones debe ser un objeto." });
      }
      const scRaw = inc.secretCode;
      if (scRaw === undefined || scRaw === null || String(scRaw).trim() === "") {
        return res.status(400).json({ error: "Cada notificación debe incluir secretCode." });
      }
      const sc = String(scRaw).trim();
      const j = mergedNotificaciones.findIndex(
        (n) => n && typeof n === "object" && String(n.secretCode).trim() === sc
      );
      if (j >= 0) {
        const merged = mergeUsuarioNotificacionItem(mergedNotificaciones[j], inc);
        merged.secretCode = sc;
        mergedNotificaciones[j] = merged;
      } else {
        const merged = mergeUsuarioNotificacionItem({ secretCode: sc }, inc);
        merged.secretCode = sc;
        mergedNotificaciones.push(merged);
      }
    }

    const vehicleNotifications = {
      ...(vehicleConfig && typeof vehicleConfig === "object" ? vehicleConfig : {}),
      uidvehicle: vehicleId,
      notificaciones: mergedNotificaciones,
    };

    let updated;
    if (idx >= 0) {
      updated = [...current];
      updated[idx] = vehicleNotifications;
    } else {
      updated = [...current, vehicleNotifications];
    }

    await userRef.update({
      notificacionesVehiculos: updated,
    });

    return res.status(200).json({
      message: "Notificaciones del vehículo guardadas correctamente.",
      uiduser: uiduser.trim(),
      uidvehicle: vehicleId,
    });
  } catch (error) {
    console.error("Error al guardar/actualizar notificaciones de usuario:", error);
    return res
      .status(500)
      .json({ error: `Error al guardar notificaciones: ${error.message}` });
  }
};

const updateNotificationUser = async (req, res) => {
  try {
    const {
      uiduser,
      uidvehicle,
      secretCode,
      ultimaRevision,
      proximaRevision,
      ultimoKM,
      proximoKM,
      intervalodias,
      intervalokm,
      intervaloDias,
      intervaloKm,
      intervaloTiempoXVencer,
      intervaloKMXVencer,
    } = req.body || {};

    if (!uiduser || typeof uiduser !== "string" || uiduser.trim() === "") {
      return res.status(400).json({ error: "uiduser es requerido." });
    }
    if (!uidvehicle || typeof uidvehicle !== "string" || uidvehicle.trim() === "") {
      return res.status(400).json({ error: "uidvehicle es requerido." });
    }
    if (!secretCode || typeof secretCode !== "string" || secretCode.trim() === "") {
      return res.status(400).json({ error: "secretCode es requerido." });
    }

    const userRef = db.collection("Usuarios").doc(uiduser.trim());
    const userSnap = await userRef.get();

    if (!userSnap.exists) {
      return res.status(404).json({ error: "Usuario no encontrado." });
    }

    const userData = userSnap.data() || {};
    const current = Array.isArray(userData.notificacionesVehiculos)
      ? userData.notificacionesVehiculos
      : [];

    const vehicleId = uidvehicle.trim();
    const vehicleIndex = current.findIndex(
      (item) => item && typeof item === "object" && item.uidvehicle === vehicleId
    );

    if (vehicleIndex < 0) {
      return res.status(404).json({
        error: "No se encontró configuración de notificaciones para ese vehículo.",
      });
    }

    const vehicleConfig = current[vehicleIndex] || {};
    const currentNotificaciones = Array.isArray(vehicleConfig.notificaciones)
      ? vehicleConfig.notificaciones
      : [];

    const notifIndex = currentNotificaciones.findIndex(
      (n) => n && typeof n === "object" && n.secretCode === secretCode.trim()
    );

    if (notifIndex < 0) {
      return res.status(404).json({
        error: "No se encontró notificación para el secretCode indicado.",
      });
    }

    const updatedNotificaciones = [...currentNotificaciones];
    const dias =
      intervalodias !== undefined && intervalodias !== null
        ? intervalodias
        : intervaloDias !== undefined && intervaloDias !== null
          ? intervaloDias
          : updatedNotificaciones[notifIndex].intervalodias ??
            updatedNotificaciones[notifIndex].intervaloDias ??
            "";
    const km =
      intervalokm !== undefined && intervalokm !== null
        ? intervalokm
        : intervaloKm !== undefined && intervaloKm !== null
          ? intervaloKm
          : updatedNotificaciones[notifIndex].intervalokm ??
            updatedNotificaciones[notifIndex].intervaloKM ??
            "";

    updatedNotificaciones[notifIndex] = {
      ...updatedNotificaciones[notifIndex],
      ultimaRevision: ultimaRevision ?? updatedNotificaciones[notifIndex].ultimaRevision ?? "",
      proximaRevision:
        proximaRevision ?? updatedNotificaciones[notifIndex].proximaRevision ?? "",
      ultimoKM: ultimoKM ?? updatedNotificaciones[notifIndex].ultimoKM ?? "",
      proximoKM: proximoKM ?? updatedNotificaciones[notifIndex].proximoKM ?? "",
      intervalodias: dias,
      intervalokm: km,
      ...(intervaloTiempoXVencer !== undefined && intervaloTiempoXVencer !== null
        ? { intervaloTiempoXVencer }
        : {}),
      ...(intervaloKMXVencer !== undefined && intervaloKMXVencer !== null
        ? { intervaloKMXVencer }
        : {}),
    };

    const updatedVehicles = [...current];
    updatedVehicles[vehicleIndex] = {
      ...vehicleConfig,
      uidvehicle: vehicleId,
      notificaciones: updatedNotificaciones,
    };

    await userRef.update({
      notificacionesVehiculos: updatedVehicles,
    });

    return res.status(200).json({
      message: "Notificación del vehículo actualizada correctamente.",
      uiduser: uiduser.trim(),
      uidvehicle: vehicleId,
      secretCode: secretCode.trim(),
    });
  } catch (error) {
    console.error("Error al actualizar notificación de usuario:", error);
    return res
      .status(500)
      .json({ error: `Error al actualizar notificación: ${error.message}` });
  }
};

const getVehiculosByUsuarioUid = async (req, res) => {
  try {
    const { uid } = req.body || {};

    if (!uid || typeof uid !== "string" || uid.trim() === "") {
      return res.status(400).json({ error: "Se debe proporcionar el uid del usuario." });
    }

    const usuarioRef = db.collection("Usuarios").doc(uid.trim());
    const usuarioDoc = await usuarioRef.get();

    if (!usuarioDoc.exists) {
      return res.status(404).json({ error: "Usuario no encontrado." });
    }

    const vehiculosSnapshot = await usuarioRef.collection("Vehiculos").get();

    const vehiculos = vehiculosSnapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    res.status(200).json(vehiculos);
  } catch (error) {
    console.error("Error al obtener vehículos del usuario:", error);
    res.status(500).json({ error: `Error al obtener vehículos: ${error.message}` });
  }
};

const getTiposVehiculo = async (req, res) => {
  try {
    const snapshot = await db.collection("Tipo_Vehiculo").get();

    if (snapshot.empty) {
      return res.status(200).json([]);
    }

    const tipos = snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    return res.status(200).json(tipos);
  } catch (error) {
    console.error("Error al obtener tipos de vehículo:", error);
    return res
      .status(500)
      .json({ error: `Error al obtener tipos de vehículo: ${error.message}` });
  }
};

const vehiculoCoalesceEmpty = (v) => (v == null ? "" : v);

const vehiculoPayloadIsEmpty = (v) => v == null || (typeof v === "string" && v.trim() === "");

const vehiculoPayloadIsHttpUrl = (v) =>
  typeof v === "string" && /^https?:\/\//i.test(v.trim());

const vehiculoValueToTimestamp = (v) => {
  if (!v) return "";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "";
  return admin.firestore.Timestamp.fromDate(d);
};

const vehiculoParseBase64File = (input) => {
  if (!input || typeof input !== "string" || !input.trim()) return null;
  let s = input.trim();
  let contentType = "image/jpeg";
  let ext = "jpg";
  const dataUrl = /^data:([^;]+);base64,([\s\S]+)$/i.exec(s);
  if (dataUrl) {
    contentType = dataUrl[1].split(";")[0].trim().toLowerCase();
    s = dataUrl[2].replace(/\s/g, "");
  } else {
    s = s.replace(/\s/g, "");
  }
  let buffer;
  try {
    buffer = Buffer.from(s, "base64");
  } catch {
    return null;
  }
  if (!buffer || !buffer.length) return null;
  if (dataUrl) {
    if (contentType.includes("pdf")) {
      ext = "pdf";
      contentType = "application/pdf";
    } else if (contentType.includes("png")) {
      ext = "png";
      contentType = "image/png";
    } else {
      ext = "jpg";
      contentType = "image/jpeg";
    }
  } else {
    if (buffer[0] === 0xff && buffer[1] === 0xd8) {
      contentType = "image/jpeg";
      ext = "jpg";
    } else if (buffer[0] === 0x89 && buffer[1] === 0x50) {
      contentType = "image/png";
      ext = "png";
    } else if (buffer.slice(0, 4).toString("ascii") === "%PDF") {
      contentType = "application/pdf";
      ext = "pdf";
    }
  }
  return { buffer, contentType, ext };
};

const vehiculoUploadDocumentFile = async (uidTrim, vehicleId, fileBaseName, base64Input) => {
  const parsed = vehiculoParseBase64File(base64Input);
  if (!parsed) return "";
  const storagePath = `vehicles/${uidTrim}/${vehicleId}/documents/${fileBaseName}.${parsed.ext}`;
  // Documento sensible: privado, con enlace de descarga con clave.
  return subirArchivoPrivado(storagePath, parsed.buffer, parsed.contentType);
};

const vehiculoUploadMainImage = async (uidTrim, vehicleId, imagenBase64) => {
  if (!imagenBase64 || typeof imagenBase64 !== "string" || !imagenBase64.trim()) return "";
  let raw = imagenBase64.trim();
  const du = /^data:[^;]+;base64,([\s\S]+)$/i.exec(raw);
  if (du) raw = du[1].replace(/\s/g, "");
  else raw = raw.replace(/\s/g, "");
  const buffer = Buffer.from(raw, "base64");
  const storagePath = `vehicles/${uidTrim}/${vehicleId}/${vehicleId}.jpg`;
  const file = bucket.file(storagePath);
  await new Promise((resolve, reject) => {
    file.save(buffer, {
      metadata: { contentType: "image/jpeg" },
      public: true,
      validation: "md5",
    }, (err) => (err ? reject(err) : resolve()));
  });
  const baseUrl = `https://storage.googleapis.com/${bucket.name}/${storagePath}`;
  return `${baseUrl}?t=${Date.now()}`;
};

/** Crear: solo sube si hay base64; URL http(s) o vacío se ignoran para la subida. */
const vehiculoAppendCreateDocUrl = async (docUrlUpdates, uidTrim, vehicleId, raw, urlKey, fileBase) => {
  if (vehiculoPayloadIsEmpty(raw)) return;
  if (vehiculoPayloadIsHttpUrl(raw)) return;
  const url = await vehiculoUploadDocumentFile(uidTrim, vehicleId, fileBase, raw);
  if (url) docUrlUpdates[urlKey] = url;
};

/** Actualizar: vacío → limpiar; URL http(s) → mantener; base64 → subir. */
const vehiculoResolveUpdateDocUrl = async (uidTrim, vehicleId, raw, urlKey, fileBase, existing) => {
  if (vehiculoPayloadIsEmpty(raw)) return "";
  if (vehiculoPayloadIsHttpUrl(raw)) return existing[urlKey] || "";
  const url = await vehiculoUploadDocumentFile(uidTrim, vehicleId, fileBase, raw);
  return url || existing[urlKey] || "";
};

const usuarioConductorUploadDoc = async (uidTrim, fileBaseName, base64Input) => {
  const parsed = vehiculoParseBase64File(base64Input);
  if (!parsed) return "";
  const storagePath = `usuarios/${uidTrim}/documentos_conductor/${fileBaseName}.${parsed.ext}`;
  // Licencia y certificado médico: privados, con enlace de descarga con clave.
  return subirArchivoPrivado(storagePath, parsed.buffer, parsed.contentType);
};

/** Misma regla que vehículos: vacío → limpiar; URL http(s) → mantener; base64 → subir. El nombre en Firestore = bodyKey (ej. licencia_frente_base64 guarda la URL). */
const usuarioConductorResolveDocField = async (uidTrim, raw, firestoreKey, fileBase, existing) => {
  if (vehiculoPayloadIsEmpty(raw)) return "";
  if (vehiculoPayloadIsHttpUrl(raw)) return existing[firestoreKey] || "";
  const url = await usuarioConductorUploadDoc(uidTrim, fileBase, raw);
  return url || existing[firestoreKey] || "";
};

const saveOrUpdateVehiculo = async (req, res) => {
  try {
    const body = req.body || {};
    const {
      uiduser,
      uidvehicle,
      imagen_base64,
      certificado_circulacion_frente_base64,
      certificado_circulacion_reverso_base64,
      rcv_documento_frente_base64,
      rcv_documento_reverso_base64,
      rcv_fecha_vencimiento,
      trimestres_frente_base64,
      trimestres_reverso_base64,
      trimestres_fecha_vencimiento,
    } = body;

    if (!uiduser || typeof uiduser !== "string" || uiduser.trim() === "") {
      return res.status(400).json({ error: "Se debe proporcionar uiduser." });
    }

    const uidTrim = uiduser.trim();
    const usuarioRef = db.collection("Usuarios").doc(uidTrim);
    const usuarioDoc = await usuarioRef.get();
    if (!usuarioDoc.exists) {
      return res.status(404).json({ error: "Usuario no encontrado." });
    }

    const vehiculosRef = usuarioRef.collection("Vehiculos");
    const isCreate = !uidvehicle || (typeof uidvehicle === "string" && uidvehicle.trim() === "");

    const docData = {
      vehiculo_placa: vehiculoCoalesceEmpty(body.vehiculo_placa),
      vehiculo_marca: vehiculoCoalesceEmpty(body.vehiculo_marca),
      vehiculo_modelo: vehiculoCoalesceEmpty(body.vehiculo_modelo),
      vehiculo_anio: vehiculoCoalesceEmpty(body.vehiculo_anio),
      vehiculo_color: vehiculoCoalesceEmpty(body.vehiculo_color),
      tipo_vehiculo: vehiculoCoalesceEmpty(body.tipo_vehiculo),
      uid_tipo_vehiculo: vehiculoCoalesceEmpty(body.uid_tipo_vehiculo),

      KM: vehiculoCoalesceEmpty(body.KM),
      KM_correa_tiempo: vehiculoCoalesceEmpty(body.KM_correa_tiempo),
      KM_ultima_rotacion_cauchos: vehiculoCoalesceEmpty(body.KM_ultima_rotacion_cauchos),
      proximo_cambio_aceite: vehiculoValueToTimestamp(body.proximo_cambio_aceite),
      ultimo_cambio_bujias_filtro: vehiculoValueToTimestamp(body.ultimo_cambio_bujias_filtro),
      ultimo_cambio_pila_gasolina: vehiculoValueToTimestamp(body.ultimo_cambio_pila_gasolina),
      ultimo_lavado: vehiculoValueToTimestamp(body.ultimo_lavado),
      ultima_vez_gasolina: vehiculoValueToTimestamp(body.ultima_vez_gasolina),
      ultima_vez_alineacion: vehiculoValueToTimestamp(body.ultima_vez_alineacion),
      contratacion_RCV: vehiculoCoalesceEmpty(body.contratacion_RCV),
      grua: vehiculoCoalesceEmpty(body.grua),
      activo: vehiculoCoalesceEmpty(body.activo),
      por_defecto: vehiculoCoalesceEmpty(body.por_defecto),

      // Ficha técnica
      capacidad_tanque_combustible: vehiculoCoalesceEmpty(body.capacidad_tanque_combustible),
      cilindrada: vehiculoCoalesceEmpty(body.cilindrada),
      numero_cilindros: vehiculoCoalesceEmpty(body.numero_cilindros),
      tipo_aceite_motor: vehiculoCoalesceEmpty(body.tipo_aceite_motor),
      viscosidad_aceite_motor: vehiculoCoalesceEmpty(body.viscosidad_aceite_motor),
      marca_aceite_motor: vehiculoCoalesceEmpty(body.marca_aceite_motor),
      litros_aceite: vehiculoCoalesceEmpty(body.litros_aceite),
      tipo_aceite_diferencial: vehiculoCoalesceEmpty(body.tipo_aceite_diferencial),
      viscosidad_aceite_diferencial: vehiculoCoalesceEmpty(body.viscosidad_aceite_diferencial),
      tipo_aceite_transmision: vehiculoCoalesceEmpty(body.tipo_aceite_transmision),
      tipo_refrigerante: vehiculoCoalesceEmpty(body.tipo_refrigerante),
      tecnologia_refrigerante: vehiculoCoalesceEmpty(body.tecnologia_refrigerante),
      tipo_liga_frenos: vehiculoCoalesceEmpty(body.tipo_liga_frenos),
      amperaje_bateria: vehiculoCoalesceEmpty(body.amperaje_bateria),
      tamano_neumatico: vehiculoCoalesceEmpty(body.tamano_neumatico),
      tamano_rin: vehiculoCoalesceEmpty(body.tamano_rin),
      presion_neumatico: vehiculoCoalesceEmpty(body.presion_neumatico),
      marca_bujia: vehiculoCoalesceEmpty(body.marca_bujia),
      codigo_bujia: vehiculoCoalesceEmpty(body.codigo_bujia),
      nivel_blindaje: vehiculoCoalesceEmpty(body.nivel_blindaje),

      // Documentación (URLs en Storage; fechas como Timestamp)
      certificado_circulacion_frente_url: "",
      certificado_circulacion_reverso_url: "",
      rcv_documento_frente_url: "",
      rcv_documento_reverso_url: "",
      rcv_fecha_vencimiento: vehiculoValueToTimestamp(rcv_fecha_vencimiento),
      trimestres_frente_url: "",
      trimestres_reverso_url: "",
      trimestres_fecha_vencimiento: vehiculoValueToTimestamp(trimestres_fecha_vencimiento),
    };

    // Serial N.I.V. (app 1.4.15+). Solo se toca si llega en el envío: una
    // versión anterior de la app, que no lo conoce, no lo borra al editar.
    // Clave ausente: se conserva. Texto vacío: se borra. Texto que no es un
    // serial válido: se rechaza sin cambiar nada.
    if (typeof body.vehiculo_niv === "string") {
      if (body.vehiculo_niv.trim() === "") {
        docData.vehiculo_niv = "";
      } else {
        const serial = require("./documentoVehiculo").limpiarSerial(body.vehiculo_niv);
        if (!serial) {
          return res.status(400).json({ error: "El serial NIV debe tener entre 5 y 25 letras o números." });
        }
        docData.vehiculo_niv = serial;
      }
    }

    if (isCreate) {
      const newRef = await vehiculosRef.add(docData);
      const vehicleId = newRef.id;

      const docUrlUpdates = {};
      await vehiculoAppendCreateDocUrl(docUrlUpdates, uidTrim, vehicleId, certificado_circulacion_frente_base64, "certificado_circulacion_frente_url", "certificado_circulacion_frente");
      await vehiculoAppendCreateDocUrl(docUrlUpdates, uidTrim, vehicleId, certificado_circulacion_reverso_base64, "certificado_circulacion_reverso_url", "certificado_circulacion_reverso");
      await vehiculoAppendCreateDocUrl(docUrlUpdates, uidTrim, vehicleId, rcv_documento_frente_base64, "rcv_documento_frente_url", "rcv_documento_frente");
      await vehiculoAppendCreateDocUrl(docUrlUpdates, uidTrim, vehicleId, rcv_documento_reverso_base64, "rcv_documento_reverso_url", "rcv_documento_reverso");
      await vehiculoAppendCreateDocUrl(docUrlUpdates, uidTrim, vehicleId, trimestres_frente_base64, "trimestres_frente_url", "trimestres_frente");
      await vehiculoAppendCreateDocUrl(docUrlUpdates, uidTrim, vehicleId, trimestres_reverso_base64, "trimestres_reverso_url", "trimestres_reverso");

      const pathUrl = await vehiculoUploadMainImage(uidTrim, vehicleId, imagen_base64);
      const patch = { ...docUrlUpdates };
      if (pathUrl) patch.path = pathUrl;
      if (Object.keys(patch).length) await newRef.update(patch);

      return res.status(201).json({
        message: "Vehículo creado.",
        uidvehicle: vehicleId,
        path: pathUrl || undefined,
        documentos: docUrlUpdates,
      });
    }

    const vehicleId = uidvehicle.trim();
    const vehicleRef = vehiculosRef.doc(vehicleId);
    const vehicleDoc = await vehicleRef.get();
    if (!vehicleDoc.exists) {
      return res.status(404).json({ error: "Vehículo no encontrado en este usuario." });
    }

    const existing = vehicleDoc.data() || {};

    docData.certificado_circulacion_frente_url = await vehiculoResolveUpdateDocUrl(
      uidTrim,
      vehicleId,
      certificado_circulacion_frente_base64,
      "certificado_circulacion_frente_url",
      "certificado_circulacion_frente",
      existing,
    );
    docData.certificado_circulacion_reverso_url = await vehiculoResolveUpdateDocUrl(
      uidTrim,
      vehicleId,
      certificado_circulacion_reverso_base64,
      "certificado_circulacion_reverso_url",
      "certificado_circulacion_reverso",
      existing,
    );
    docData.rcv_documento_frente_url = await vehiculoResolveUpdateDocUrl(
      uidTrim,
      vehicleId,
      rcv_documento_frente_base64,
      "rcv_documento_frente_url",
      "rcv_documento_frente",
      existing,
    );
    docData.rcv_documento_reverso_url = await vehiculoResolveUpdateDocUrl(
      uidTrim,
      vehicleId,
      rcv_documento_reverso_base64,
      "rcv_documento_reverso_url",
      "rcv_documento_reverso",
      existing,
    );
    docData.trimestres_frente_url = await vehiculoResolveUpdateDocUrl(
      uidTrim,
      vehicleId,
      trimestres_frente_base64,
      "trimestres_frente_url",
      "trimestres_frente",
      existing,
    );
    docData.trimestres_reverso_url = await vehiculoResolveUpdateDocUrl(
      uidTrim,
      vehicleId,
      trimestres_reverso_base64,
      "trimestres_reverso_url",
      "trimestres_reverso",
      existing,
    );

    let pathUrl = "";
    if (imagen_base64 && typeof imagen_base64 === "string" && imagen_base64.trim()) {
      await vehicleRef.update({ path: admin.firestore.FieldValue.delete() });
      pathUrl = await vehiculoUploadMainImage(uidTrim, vehicleId, imagen_base64);
      if (pathUrl) {
        docData.path = pathUrl;
      }
    }

    await vehicleRef.update(docData);
    return res.status(200).json({
      message: "Vehículo actualizado.",
      uidvehicle: vehicleId,
      path: pathUrl || undefined,
      documentos: {
        certificado_circulacion_frente_url: docData.certificado_circulacion_frente_url || undefined,
        certificado_circulacion_reverso_url: docData.certificado_circulacion_reverso_url || undefined,
        rcv_documento_frente_url: docData.rcv_documento_frente_url || undefined,
        rcv_documento_reverso_url: docData.rcv_documento_reverso_url || undefined,
        trimestres_frente_url: docData.trimestres_frente_url || undefined,
        trimestres_reverso_url: docData.trimestres_reverso_url || undefined,
      },
    });
  } catch (error) {
    console.error("Error al guardar/actualizar vehículo:", error);
    res.status(500).json({ error: `Error al guardar vehículo: ${error.message}` });
  }
};

/**
 * Registro seguro: obtiene o crea la cuenta de Firebase Auth para un alta nueva.
 *
 * Antes, si el correo ya existía, se le cambiaba la contraseña a la recibida
 * (cualquiera podía tomar la cuenta de otro, incluidos Admins). Ahora:
 *  - Cuenta nueva            -> se crea.
 *  - Cuenta con Google/Apple -> solo si trae idToken válido del mismo usuario.
 *  - Cuenta huérfana (sin documento en Usuarios/Admins y que nunca inició
 *    sesión: quedó a medias en un registro fallido) -> se repara.
 *  - Cualquier otro caso     -> error 409 "ya registrado".
 */
const registroError = (status, message) => {
  const err = new Error(message);
  err.httpStatus = status;
  return err;
};

const obtenerOCrearCuentaRegistro = async ({ email, password, phone, displayName, idToken }) => {
  const phoneForAuth = String(phone || "").replace(/\s+/g, "");
  const basePayload = { email, displayName: displayName || "", disabled: false };
  if (phoneForAuth) basePayload.phoneNumber = `+58${phoneForAuth}`;

  let existing = null;
  try {
    existing = await admin.auth().getUserByEmail(email);
  } catch (error) {
    if (error.code !== "auth/user-not-found") throw error;
  }

  if (!existing) {
    if (!password && !idToken) {
      throw registroError(400, "La contraseña es obligatoria.");
    }
    const createPayload = { ...basePayload };
    if (password) createPayload.password = password;
    return admin.auth().createUser(createPayload);
  }

  // Cuenta creada en el cliente con Google/Apple: debe probar que es suya.
  if (idToken) {
    let decoded;
    try {
      decoded = await admin.auth().verifyIdToken(idToken);
    } catch (e) {
      throw registroError(401, "La sesión no es válida. Inicia sesión de nuevo.");
    }
    if (decoded.uid !== existing.uid) {
      throw registroError(403, "La sesión no corresponde a este correo.");
    }
    const { email: _e, ...rest } = basePayload; // no cambiamos el correo
    return admin.auth().updateUser(existing.uid, rest);
  }

  const [usuarioDoc, adminSnap] = await Promise.all([
    db.collection("Usuarios").doc(existing.uid).get(),
    db.collection("Admins").where("email", "==", email).limit(1).get(),
  ]);
  const nuncaInicioSesion = !existing.metadata || !existing.metadata.lastSignInTime;
  const esHuerfana = !usuarioDoc.exists && adminSnap.empty && nuncaInicioSesion;

  if (!esHuerfana) {
    throw registroError(409, "Este correo ya está registrado. Inicia sesión o recupera tu contraseña.");
  }

  const repairPayload = { ...basePayload };
  if (password) repairPayload.password = password;
  return admin.auth().updateUser(existing.uid, repairPayload);
};

const SaveClient = async (req, res) => {
  try {
    // Recibir los datos del cliente desde el cuerpo de la solicitud
    const { Nombre, cedula, phone, email, password, estado, base64, token } = req.body;

    // Validar el formato del teléfono (ejemplo: debe tener 10 dígitos)
    const phoneRegex = /^\d{10}$/;
    if (!phoneRegex.test(phone)) {
      return res
        .status(400)
        .send("El teléfono debe contener 10 caracteres numéricos");
    }

    let userRecord;
    try {
      userRecord = await obtenerOCrearCuentaRegistro({ email, password, phone, displayName: Nombre });
    } catch (error) {
      if (error.httpStatus) {
        return res.status(error.httpStatus).send({ message: error.message });
      }
      throw error;
    }

    // Obtener el UID del usuario
    const uid = userRecord.uid;

    // Subir la imagen de perfil al Storage
    let imageUrl = "";
    if (base64) {
      const buffer = Buffer.from(base64, "base64");
      const file = bucket.file(`profileImages/${uid}.jpg`);

      await file.save(buffer, {
        metadata: { contentType: "image/jpeg" },
        public: true,
        validation: "md5",
      });

      imageUrl = `https://storage.googleapis.com/${bucket.name}/profileImages/${uid}.jpg`;
    }

    // Crear o actualizar el documento en la colección "Usuarios"
    const infoUserCreated = {
      uid: uid,
      nombre: Nombre,
      cedula: cedula,
      phone: phone,
      typeUser: "Cliente",
      email: email,
      estado: estado,
      image_perfil: imageUrl, // Guardar la URL de la imagen de perfil
      token: token,
      createdAt: new Date(),
    };

    await db
      .collection("Usuarios")
      .doc(uid)
      .set(infoUserCreated, { merge: true });

    // Enviar correo de bienvenida
    const htmlContent = `
      <!DOCTYPE html>
          <html>
          <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Bienvenido a Solvers</title>
          </head>
          <body style="font-family: 'Plus Jakarta Sans', 'Segoe UI', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #eef5f9;">
            <table cellpadding="0" cellspacing="0" border="0" style="max-width: 600px; width: 100%; margin: 20px auto; border-radius: 12px; overflow: hidden; background-color: #ffffff; box-shadow: 0px 7px 30px 0px rgba(90, 114, 123, 0.11);">
              <!-- Header superior con borde azul -->
              <tr>
                <td style="height: 5px; background: linear-gradient(135deg, #5D87FF 0%, #4669d9 100%);"></td>
              </tr>

              <!-- Logo y título -->
              <tr>
                <td style="padding: 40px 30px; text-align: center; background-color: #ffffff;">
                  <table cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
                    <tr>
                      <td style="text-align: center;">
                        <img src="https://firebasestorage.googleapis.com/v0/b/talleres-solvers-app.firebasestorage.app/o/data%2Flogo%2Fsolverslogo.png?alt=media&token=c2937894-0be6-431b-a0df-4b5288fecfd5" 
                            alt="Solvers Logo" 
                            style="height: 40px; margin-bottom: 20px;">
                        <h1 style="margin: 0; font-size: 24px; color: #2B3445; font-weight: 600;">¡Bienvenido a <strong>Solvers</strong>! Nos alegra tenerte con nosotros.</h1>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
              
              <!-- Contenido principal -->
              <tr>
                <td style="padding: 0 30px 30px;">
                  <table cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
                    <tr>
                      <td>
  <h2 style="margin: 0 0 20px; color: #2B3445; font-size: 18px; font-weight: 600;">Hola ${Nombre},</h2>
  
  <p style="margin: 0 0 20px; color: #2B3445; font-size: 15px; line-height: 1.6;">
    Has sido registrado exitosamente en nuestra plataforma de servicios de mecánica. Desde ahora, podrás solicitar ayuda de profesionales para resolver cualquier inconveniente con tu vehículo, estés donde estés.
  </p>
  
  <p style="margin: 0 0 20px; color: #2B3445; font-size: 15px; line-height: 1.6;">
    Tu cuenta está vinculada al correo:  
    <span style="color: #5D87FF; font-weight: 600;">${email}</span>
  </p>

  <p style="margin: 0 0 20px; color: #2B3445; font-size: 15px; line-height: 1.6;">
    ¿Listo para empezar? Ingresa a la app y solicita tu primer servicio cuando lo necesites.
  </p>
</td>

                    </tr>
                  </table>
                </td>
              </tr>
              
              <!-- Footer -->
              <tr>
                <td style="background-color: #f5f6f8; padding: 30px; text-align: center; border-top: 1px solid #e9ecef;">
                  <p style="margin: 0 0 10px; color: #2B3445; font-size: 14px; font-weight: 600;">
                    Solvers, C.A.
                  </p>
                  <p style="margin: 0 0 5px; color: #6C757D; font-size: 12px;">
                    Este es un correo automático, por favor no respondas a este mensaje.
                  </p>
                  <p style="margin: 0; color: #6C757D; font-size: 12px;">
                    © ${new Date().getFullYear()} Solvers, C.A. Todos los derechos reservados.
                  </p>
                </td>
              </tr>
            </table>
          </body>
          </html>
    `;

    try {
      await sendEmail(email, htmlContent, '¡Bienvenido a Solvers!');
    } catch (emailError) {
      console.error("Error al enviar el correo de bienvenida:", emailError);
      // No interrumpimos el flujo si falla el envío del correo
    }

    // Si antes empezó un registro de taller con este correo o teléfono, ya
    // tiene cuenta: su borrador sale de «Registros incompletos».
    await require("./registroIncompleto").marcarCompletado({ email, phone });

    // Responder con el ID del documento creado o actualizado
    res.status(201).send({ message: "Usuario guardado con éxito", uid: uid });
  } catch (error) {
    console.error("Error al guardar el usuario:", error);

    // Manejar errores específicos de Firebase
    if (error.code === "auth/email-already-exists") {
      return res
        .status(400)
        .send({ message: "El correo electrónico ya está en uso" });
    } else if (error.code === "auth/invalid-email") {
      return res
        .status(400)
        .send({ message: "El correo electrónico proporcionado no es válido" });
    } else if (error.code === "auth/weak-password") {
      return res
        .status(400)
        .send({ message: "La contraseña es demasiado débil" });
    } else if (error.code === "auth/phone-number-already-exists") {
      return res
        .status(400)
        .send({ message: "El número telefónico ya existe" });
    }

    // En caso de un error inesperado
    res.status(500).send("Error al guardar el usuario");
  }
};

// Crea un Cliente a partir de una cuenta de Google ya autenticada en el
// cliente (Firebase Auth). No recrea credenciales (no hay password); solo
// genera el documento en la colección "Usuarios". Pensado para "entrar
// directo" tras iniciar sesión con Google sin llenar formularios.
const SaveClientGoogle = async (req, res) => {
  try {
    const { uid, email, nombre, token, authProvider, idToken } = req.body;
    const provider = authProvider === "apple" ? "apple" : "google";

    if (!uid || !email || !idToken) {
      return res
        .status(400)
        .send({ message: "Faltan datos de la cuenta de Google/Apple (uid, email o idToken)" });
    }

    // Debe probar que la cuenta es suya; antes bastaba con enviar un uid
    // para recibir el documento completo de cualquier usuario.
    try {
      const decoded = await admin.auth().verifyIdToken(idToken);
      if (decoded.uid !== uid) {
        return res.status(403).send({ message: "La sesión no corresponde a esta cuenta." });
      }
    } catch (e) {
      return res.status(401).send({ message: "La sesión no es válida. Inicia sesión de nuevo." });
    }

    // El usuario ya existe en Firebase Auth (creado vía Google en el cliente);
    // solo verificamos su existencia, no tocamos sus credenciales.
    let userRecord;
    try {
      userRecord = await admin.auth().getUser(uid);
    } catch (error) {
      if (error.code === "auth/user-not-found") {
        return res
          .status(404)
          .send({ message: "La cuenta de Google no existe en Firebase Auth" });
      }
      throw error;
    }

    // Si ya tiene documento en Usuarios, devolverlo sin duplicar.
    const userDocRef = db.collection("Usuarios").doc(uid);
    const existingDoc = await userDocRef.get();
    if (existingDoc.exists) {
      return res.status(200).send({
        message: "El usuario ya estaba registrado",
        userData: { uid, ...existingDoc.data() },
      });
    }

    const infoUserCreated = {
      uid: uid,
      nombre: nombre || userRecord.displayName || "",
      cedula: "",
      phone: "",
      typeUser: "Cliente",
      email: email,
      estado: "",
      image_perfil: userRecord.photoURL || "",
      authProvider: provider,
      token: token || "",
      createdAt: new Date(),
    };

    await userDocRef.set(infoUserCreated, { merge: true });

    // Correo de bienvenida (no interrumpe el flujo si falla).
    try {
      const htmlContent = `
        <!DOCTYPE html>
        <html>
        <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Bienvenido a Solvers</title></head>
        <body style="font-family: 'Segoe UI', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #eef5f9;">
          <table cellpadding="0" cellspacing="0" border="0" style="max-width: 600px; width: 100%; margin: 20px auto; border-radius: 12px; overflow: hidden; background-color: #ffffff; box-shadow: 0px 7px 30px 0px rgba(90,114,123,0.11);">
            <tr><td style="height: 5px; background: linear-gradient(135deg, #5D87FF 0%, #4669d9 100%);"></td></tr>
            <tr><td style="padding: 40px 30px; text-align: center;">
              <img src="https://firebasestorage.googleapis.com/v0/b/talleres-solvers-app.firebasestorage.app/o/data%2Flogo%2Fsolverslogo.png?alt=media&token=c2937894-0be6-431b-a0df-4b5288fecfd5" alt="Solvers Logo" style="height: 40px; margin-bottom: 20px;">
              <h1 style="margin: 0; font-size: 22px; color: #2B3445; font-weight: 600;">¡Bienvenido a <strong>Solvers</strong>!</h1>
            </td></tr>
            <tr><td style="padding: 0 30px 30px;">
              <h2 style="margin: 0 0 16px; color: #2B3445; font-size: 18px; font-weight: 600;">Hola ${nombre || ""},</h2>
              <p style="margin: 0; color: #2B3445; font-size: 15px;">Tu cuenta se creó correctamente con Google. Ya puedes solicitar servicios y gestionar tus vehículos desde la app.</p>
            </td></tr>
            <tr><td style="background-color: #f5f6f8; padding: 24px 30px; text-align: center; border-top: 1px solid #e9ecef;">
              <p style="margin: 0 0 6px; color: #2B3445; font-size: 14px; font-weight: 600;">Solvers, C.A.</p>
              <p style="margin: 0; color: #6C757D; font-size: 12px;">© ${new Date().getFullYear()} Solvers, C.A. Todos los derechos reservados.</p>
            </td></tr>
          </table>
        </body>
        </html>
      `;
      await sendEmail(email, htmlContent, "¡Bienvenido a Solvers!");
    } catch (emailError) {
      console.error("Error al enviar el correo de bienvenida:", emailError);
    }

    await require("./registroIncompleto").marcarCompletado({
      email: infoUserCreated.email,
      phone: infoUserCreated.phone,
    });

    res.status(201).send({
      message: "Usuario guardado con éxito",
      userData: infoUserCreated,
    });
  } catch (error) {
    console.error("Error en SaveClientGoogle:", error);
    res.status(500).send({ message: "Error al guardar el usuario" });
  }
};

const SaveTaller = async (req, res) => {
  try {
    // Recibir los datos del taller desde el cuerpo de la solicitud
    const { Nombre, rif, phone, email, password, whats, metodos_pago, estado, base64, lat, lng, token } = req.body;

    let userRecord;
    try {
      userRecord = await obtenerOCrearCuentaRegistro({ email, password, phone, displayName: Nombre });
    } catch (error) {
      if (error.httpStatus) {
        return res.status(error.httpStatus).send({ message: error.message });
      }
      throw error;
    }

    // Obtener el UID del usuario
    const uid = userRecord.uid;

    // Subir la imagen de perfil al Storage
    let imageUrl = "";
    if (base64) {
      const buffer = Buffer.from(base64, "base64");
      const file = bucket.file(`profileImages/${uid}.jpg`);

      await file.save(buffer, {
        metadata: { contentType: "image/jpeg" },
        public: true,
        validation: "md5",
      });

      imageUrl = `https://storage.googleapis.com/${bucket.name}/profileImages/${uid}.jpg`;
    }

    // Crear o actualizar el documento en la colección "Usuarios"
    const infoUserCreated = {
      uid: uid,
      nombre: Nombre,
      rif: rif,
      phone: phone,
      typeUser: "Taller",
      email: email,
      status: "Pendiente",
      whatsapp: whats,
      metodos_pago: metodos_pago,
      estado: estado,
      image_perfil: imageUrl, // Guardar la URL de la imagen de perfil
      ubicacion: {
        lat: lat,
        lng: lng
      },
      token: token
    };

    await db
      .collection("Usuarios")
      .doc(uid)
      .set(infoUserCreated, { merge: true });

    const htmlContent = `
      <!DOCTYPE html>
          <html>
          <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Bienvenido a Solvers</title>
          </head>
          <body style="font-family: 'Plus Jakarta Sans', 'Segoe UI', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #eef5f9;">
            <table cellpadding="0" cellspacing="0" border="0" style="max-width: 600px; width: 100%; margin: 20px auto; border-radius: 12px; overflow: hidden; background-color: #ffffff; box-shadow: 0px 7px 30px 0px rgba(90, 114, 123, 0.11);">
              <!-- Header superior con borde azul -->
              <tr>
                <td style="height: 5px; background: linear-gradient(135deg, #5D87FF 0%, #4669d9 100%);"></td>
              </tr>

              <!-- Logo y título -->
              <tr>
                <td style="padding: 40px 30px; text-align: center; background-color: #ffffff;">
                  <table cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
                    <tr>
                      <td style="text-align: center;">
                        <img src="https://firebasestorage.googleapis.com/v0/b/talleres-solvers-app.firebasestorage.app/o/data%2Flogo%2Fsolverslogo.png?alt=media&token=c2937894-0be6-431b-a0df-4b5288fecfd5" 
                            alt="Solvers Logo" 
                            style="height: 40px; margin-bottom: 20px;">
                        <h1 style="margin: 0; font-size: 24px; color: #2B3445; font-weight: 600;">¡Bienvenido a <strong>Solvers</strong>! Nos alegra tenerte con nosotros.</h1>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
              
              <!-- Contenido principal -->
              <tr>
                <td style="padding: 0 30px 30px;">
                  <table cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
                    <tr>
                     <td>
  <h2 style="margin: 0 0 20px; color: #2B3445; font-size: 18px; font-weight: 600;">Hola ${Nombre},</h2>
  
  <p style="margin: 0 0 20px; color: #2B3445; font-size: 15px; line-height: 1.6;">
    Tu taller ha sido registrado exitosamente en nuestra plataforma.
  </p>
  
  <p style="margin: 0 0 20px; color: #2B3445; font-size: 15px; line-height: 1.6;">
    A partir de ahora podrás recibir solicitudes de clientes que necesitan asistencia con sus vehículos, gestionar tus servicios, y hacer crecer tu negocio con el respaldo de Solvers.
  </p>
  
  <p style="margin: 0 0 20px; color: #2B3445; font-size: 15px; line-height: 1.6;">
    La cuenta del taller está asociada al correo:  
    <span style="color: #5D87FF; font-weight: 600;">${email}</span>
  </p>

  <p style="margin: 0 0 20px; color: #2B3445; font-size: 15px; line-height: 1.6;">
    Te invitamos a explorar la app y configurar tus servicios para comenzar a recibir clientes.
  </p>
</td>


                    </tr>
                  </table>
                </td>
              </tr>
              
              <!-- Footer -->
              <tr>
                <td style="background-color: #f5f6f8; padding: 30px; text-align: center; border-top: 1px solid #e9ecef;">
                  <p style="margin: 0 0 10px; color: #2B3445; font-size: 14px; font-weight: 600;">
                    Solvers, C.A.
                  </p>
                  <p style="margin: 0 0 5px; color: #6C757D; font-size: 12px;">
                    Este es un correo automático, por favor no respondas a este mensaje.
                  </p>
                  <p style="margin: 0; color: #6C757D; font-size: 12px;">
                    © ${new Date().getFullYear()} Solvers, C.A. Todos los derechos reservados.
                  </p>
                </td>
              </tr>
            </table>
          </body>
          </html>
    `;

    try {
      await sendEmail(email, htmlContent, '¡Bienvenido a Solvers!');
    } catch (emailError) {
      console.error("Error al enviar el correo de bienvenida:", emailError);
      // No interrumpimos el flujo si falla el envío del correo
    }

    // Responder con el ID del documento creado o actualizado
    res.status(201).send({ message: "Usuario guardado con éxito", uid: uid });
  } catch (error) {
    console.error("Error al guardar el usuario:", error);

    // Manejar errores específicos de Firebase
    if (error.code === "auth/email-already-exists") {
      return res
        .status(400)
        .send({ message: "Este email ya está registrado." });
    } else if (error.code === "auth/phone-number-already-exists") {
      return res
        .status(400)
        .send({ message: "Este número de teléfono ya está registrado." });
    } else if (error.code === "auth/invalid-phone-number") {
      return res
        .status(400)
        .send({ message: "El número de teléfono no es válido." });
    } else if (error.code === "auth/invalid-password") {
      return res.status(400).send({ message: "La contraseña es inválida." });
    }

    // En caso de un error inesperado
    res.status(500).send("Error al guardar el usuario");
  }
};

const SaveTallerExtended = async (req, res) => {
  try {
    // Recibir los datos del taller desde el cuerpo de la solicitud
    const {
      nombre,
      cedula,
      rif,
      phone,
      email,
      password,
      Direccion,
      RegComercial,
      Caracteristicas,
      Experiencia,
      LinkFacebook,
      LinkInstagram,
      LinkTiktok,
      seguro,
      checked,
      whatsapp,
      metodos_pago,
      metodos_pago_datos,
      estado,
      base64,
      rifIdFiscal,
      permisoOperacion,
      logotipoNegocio,
      fotoFrenteTaller,
      fotoInternaTaller,
      lat,
      lng,
      token,
      horarios_atencion,
      authProvider,
      responsable,
      categorias,
      especialidades,
      selfieCedula,
      fotoEquipo,
    } = req.body;

    // Persona natural y servicio a domicilio («Negocios 2 y 3»). Se valida
    // antes de crear la cuenta. Las apps anteriores no mandan nada: empresa
    // con local, como siempre.
    const negocio = require('./perfilNegocio');
    const datosNegocio = negocio.limpiarDatosNegocio(req.body);
    if (datosNegocio.error) {
      return res.status(400).send({ message: datosNegocio.error });
    }

    let userRecord;
    try {
      userRecord = await obtenerOCrearCuentaRegistro({ email, password, phone: phone || whatsapp, displayName: nombre, idToken: req.body.idToken });
    } catch (error) {
      if (error.httpStatus) {
        return res.status(error.httpStatus).send({ message: error.message });
      }
      throw error;
    }

    // Obtener el UID del usuario
    const uid = userRecord.uid;

    // Subir las imágenes al Storage
    let imageUrl = "";
    let rifIdFiscalUrl = "";
    let permisoOperacionUrl = "";
    let logotipoNegocioUrl = "";
    let fotoFrenteTallerUrl = "";
    let fotoInternaTallerUrl = "";

    // Subir imagen de perfil
    if (base64 && base64 !== "") {
      const buffer = Buffer.from(base64, "base64");
      const file = bucket.file(`profileImages/${uid}.jpg`);

      await file.save(buffer, {
        metadata: { contentType: "image/jpeg" },
        public: true,
        validation: "md5",
      });

      imageUrl = `https://storage.googleapis.com/${bucket.name}/profileImages/${uid}.jpg`;
    }

    // Subir RIF ID Fiscal (detecta el tipo real: PDF o imagen)
    let rifVerificacion = null;
    if (rifIdFiscal && rifIdFiscal !== "") {
      rifVerificacion = await verificarRifSeguro({ base64: rifIdFiscal, rif, nombre });
      rifIdFiscalUrl = (await uploadTallerDoc(uid, "rifIdFiscal", rifIdFiscal)) || rifIdFiscalUrl;
    }

    // Subir Permiso de Operación
    if (permisoOperacion && permisoOperacion !== "") {
      permisoOperacionUrl = (await uploadTallerDoc(uid, "permisoOperacion", permisoOperacion)) || permisoOperacionUrl;
    }

    // Subir Logotipo del Negocio
    if (logotipoNegocio && logotipoNegocio !== "") {
      logotipoNegocioUrl = (await uploadTallerDoc(uid, "logotipoNegocio", logotipoNegocio)) || logotipoNegocioUrl;
    }

    // Subir Foto Frente del Taller
    if (fotoFrenteTaller && fotoFrenteTaller !== "") {
      fotoFrenteTallerUrl = (await uploadTallerDoc(uid, "fotoFrenteTaller", fotoFrenteTaller)) || fotoFrenteTallerUrl;
    }

    // Subir Foto Interna del Taller
    if (fotoInternaTaller && fotoInternaTaller !== "") {
      fotoInternaTallerUrl = (await uploadTallerDoc(uid, "fotoInternaTaller", fotoInternaTaller)) || fotoInternaTallerUrl;
    }

    // Selfie con la cédula (privada, sin enlace: ver selfieCedula.js) y foto
    // del equipo de trabajo (privada).
    let selfieCedulaUrl = "";
    let fotoEquipoUrl = "";
    if (selfieCedula && selfieCedula !== "") {
      const foto = fotoDeBase64(selfieCedula);
      if (foto) selfieCedulaUrl = await require("./selfieCedula").subirSelfie(uid, foto.buffer, foto);
    }
    if (fotoEquipo && fotoEquipo !== "") {
      fotoEquipoUrl = (await uploadTallerDoc(uid, "fotoEquipo", fotoEquipo)) || "";
    }

    // Crear o actualizar el documento en la colección "Usuarios" con campos extendidos
    const infoUserCreated = {
      uid: uid,
      nombre: nombre == undefined ? '' : nombre,
      rif: rif == undefined ? '' : rif,
      phone: (phone || whatsapp || '').replace(/\s+/g, ''),
      typeUser: 'Taller',
      email: email == undefined ? '' : email.toLowerCase(),
      // La contraseña NO se guarda en Firestore: solo vive en Firebase Auth.
      // El estatus se calcula abajo, con todos los datos ya reunidos.
      responsable: responsable == undefined ? '' : String(responsable).trim(),
      Direccion: Direccion == undefined ? '' : Direccion,
      RegComercial: RegComercial == undefined ? '' : RegComercial,
      Caracteristicas: Caracteristicas == undefined ? '' : Caracteristicas,
      Experiencia: Experiencia == undefined ? '' : Experiencia,
      LinkFacebook: LinkFacebook == undefined ? '' : LinkFacebook,
      LinkInstagram: LinkInstagram == undefined ? '' : LinkInstagram,
      LinkTiktok: LinkTiktok == undefined ? '' : LinkTiktok,
      seguro: seguro == undefined ? '' : seguro,
      agenteAutorizado: checked == undefined ? false : checked,
      whatsapp: whatsapp == undefined ? '' : whatsapp,
      metodos_pago: metodos_pago == undefined ? [] : metodos_pago,
      // Datos opcionales para pagarle al taller (banco, teléfono, correo…).
      metodos_pago_datos: require('./perfilTaller').limpiarDatosPago(metodos_pago_datos),
      estado: estado == undefined ? '' : estado,
      image_perfil: imageUrl, // Guardar la URL de la imagen de perfil
      rifIdFiscal: rifIdFiscalUrl, // URL del RIF ID Fiscal
      // Resultado de comparar el documento con el RIF declarado (para el certificador)
      ...(rifVerificacion ? { rif_verificacion: rifVerificacion } : {}),
      permisoOperacion: permisoOperacionUrl, // URL del Permiso de Operación
      logotipoNegocio: logotipoNegocioUrl, // URL del Logotipo del Negocio
      fotoFrenteTaller: fotoFrenteTallerUrl, // URL de la Foto Frente del Taller
      fotoInternaTaller: fotoInternaTallerUrl, // URL de la Foto Interna del Taller
      ubicacion: {
        lat: lat == undefined ? '' : lat,
        lng: lng == undefined ? '' : lng
      },
      token: token,
      createdAt: new Date(),
      horarios_atencion: horarios_atencion == undefined ? [] : horarios_atencion,
      ...datosNegocio.campos,
      ...(selfieCedulaUrl ? { selfieCedula: selfieCedulaUrl, selfie_subida_en: new Date() } : {}),
      ...(fotoEquipoUrl ? { fotoEquipo: fotoEquipoUrl } : {}),
    };
    // Si ya está todo lo que pide su caso (RIF; local: fotos del local; solo
    // a domicilio: foto del equipo y zona; persona natural: identidad),
    // pasa directo a revisión.
    infoUserCreated.status = negocio.faltantesParaRevision(infoUserCreated).length
      ? 'En espera de documentos'
      : 'En espera por aprobación';

    // Especialidades elegidas en el registro (catálogo del cliente, con los
    // servicios que el negocio agregó a mano).
    const catalogo = require('./catalogoServicios');
    // Un taller nuevo empieza con el plan gratuito: solo se guardan tantos
    // servicios como incluye ese plan (los primeros; el primero es la
    // especialidad destacada). Así también con versiones viejas de la app.
    const topeGratis = (await totalDelPlan({ nombre: "GRATIS" }).catch(() => null)) || 5;
    const espLimpias = catalogo.limpiarEspecialidades(especialidades).slice(0, topeGratis);
    if (espLimpias.length) infoUserCreated.especialidades = espLimpias;

    // Categorías elegidas en el registro (paso "Servicios"). Con la app nueva
    // salen de las especialidades, para que los conductores lo encuentren.
    const categoriasEntrada =
      Array.isArray(categorias) && categorias.length
        ? categorias
        : espLimpias.length
          ? await catalogo.categoriasDeEspecialidades(espLimpias)
          : [];
    if (categoriasEntrada.length) {
      const limpias = categoriasEntrada
        .map((c) => ({ uid: String(c?.uid || '').trim(), nombre: String(c?.nombre || '').trim() }))
        .filter((c) => c.uid && c.nombre);
      if (limpias.length) {
        infoUserCreated.categorias = limpias;
        infoUserCreated.categoriasUids = Array.from(new Set(limpias.map((c) => c.uid)));
      }
    }

    await db
      .collection("Usuarios")
      .doc(uid)
      .set(infoUserCreated, { merge: true });

    // Req. 005: NO se crean servicios automáticos al registrarse. El cliente
    // eligió el "estado vacío guiado": las categorías quedan en el perfil y la
    // app sugiere "+ Crear servicio de ..." en la bandeja de Servicios, para
    // no publicar servicios sin precio ni foto. (serviciosPorDefecto.js se
    // conserva sin uso por si se retoma la idea.)

    const htmlContent = `
      <!DOCTYPE html>
          <html>
          <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Bienvenido a Solvers</title>
          </head>
          <body style="font-family: 'Plus Jakarta Sans', 'Segoe UI', Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; background-color: #eef5f9;">
            <table cellpadding="0" cellspacing="0" border="0" style="max-width: 600px; width: 100%; margin: 20px auto; border-radius: 12px; overflow: hidden; background-color: #ffffff; box-shadow: 0px 7px 30px 0px rgba(90, 114, 123, 0.11);">
              <!-- Header superior con borde azul -->
              <tr>
                <td style="height: 5px; background: linear-gradient(135deg, #5D87FF 0%, #4669d9 100%);"></td>
              </tr>

              <!-- Logo y título -->
              <tr>
                <td style="padding: 40px 30px; text-align: center; background-color: #ffffff;">
                  <table cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
                    <tr>
                      <td style="text-align: center;">
                        <img src="https://firebasestorage.googleapis.com/v0/b/talleres-solvers-app.firebasestorage.app/o/data%2Flogo%2Fsolverslogo.png?alt=media&token=c2937894-0be6-431b-a0df-4b5288fecfd5" 
                            alt="Solvers Logo" 
                            style="height: 40px; margin-bottom: 20px;">
                        <h1 style="margin: 0; font-size: 24px; color: #2B3445; font-weight: 600;">¡Bienvenido a <strong>Solvers</strong>! Nos alegra tenerte con nosotros.</h1>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
              
              <!-- Contenido principal -->
              <tr>
                <td style="padding: 0 30px 30px;">
                  <table cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
                    <tr>
                     <td>
  <h2 style="margin: 0 0 20px; color: #2B3445; font-size: 18px; font-weight: 600;">Hola ${nombre},</h2>
  
  <p style="margin: 0 0 20px; color: #2B3445; font-size: 15px; line-height: 1.6;">
    Tu taller ha sido registrado exitosamente en nuestra plataforma con información extendida.
  </p>
  
  <p style="margin: 0 0 20px; color: #2B3445; font-size: 15px; line-height: 1.6;">
    A partir de ahora podrás recibir solicitudes de clientes que necesitan asistencia con sus vehículos, gestionar tus servicios, y hacer crecer tu negocio con el respaldo de Solvers.
  </p>
  
  <p style="margin: 0 0 20px; color: #2B3445; font-size: 15px; line-height: 1.6;">
    La cuenta del taller está asociada al correo:  
    <span style="color: #5D87FF; font-weight: 600;">${email}</span>
  </p>

  <p style="margin: 0 0 20px; color: #2B3445; font-size: 15px; line-height: 1.6;">
    Tu solicitud está en proceso de revisión. Te notificaremos una vez que sea aprobada.
  </p>
</td>


                    </tr>
                  </table>
                </td>
              </tr>
              
              <!-- Footer -->
              <tr>
                <td style="background-color: #f5f6f8; padding: 30px; text-align: center; border-top: 1px solid #e9ecef;">
                  <p style="margin: 0 0 10px; color: #2B3445; font-size: 14px; font-weight: 600;">
                    Solvers, C.A.
                  </p>
                  <p style="margin: 0 0 5px; color: #6C757D; font-size: 12px;">
                    Este es un correo automático, por favor no respondas a este mensaje.
                  </p>
                  <p style="margin: 0; color: #6C757D; font-size: 12px;">
                    © ${new Date().getFullYear()} Solvers, C.A. Todos los derechos reservados.
                  </p>
                </td>
              </tr>
            </table>
          </body>
          </html>
    `;

    try {
      await sendEmail(email, htmlContent, '¡Bienvenido a Solvers!');
    } catch (emailError) {
      console.error("Error al enviar el correo de bienvenida:", emailError);
      // No interrumpimos el flujo si falla el envío del correo
    }

    // Req. 003: el registro se completó; se retira su borrador de "incompletos".
    require("./registroIncompleto").marcarCompletado({ email, phone: phone || whatsapp });

    // Responder con el ID del documento creado o actualizado
    res.status(201).send({ message: "Usuario guardado con éxito", uid: uid });
  } catch (error) {
    console.error("Error al guardar el usuario:", error);

    // Manejar errores específicos de Firebase
    if (error.code === "auth/email-already-exists") {
      return res
        .status(400)
        .send({ message: "Este email ya está registrado." });
    } else if (error.code === "auth/phone-number-already-exists") {
      return res
        .status(400)
        .send({ message: "Este número de teléfono ya está registrado." });
    } else if (error.code === "auth/invalid-phone-number") {
      return res
        .status(400)
        .send({ message: "El número de teléfono no es válido." });
    } else if (error.code === "auth/invalid-password") {
      return res.status(400).send({ message: "La contraseña es inválida." });
    }

    // En caso de un error inesperado
    res.status(500).send("Error al guardar el usuario");
  }
};

// Función para autenticar usuarios
/**
 * Token para que la app abra una sesión de Firebase Auth (signInWithCustomToken)
 * y mande un ID token verificable en cada llamada (middlewares/auth.js).
 * Si falla no se bloquea el inicio de sesión: la app sigue como antes.
 */
const { fichaDeCuenta } = require("./fichaDeCuenta");
const { esConductorDe, esTallerDe, negar } = require("./permisosSolicitud");
const crearTokenSesion = async uid => {
  try {
    return await admin.auth().createCustomToken(uid);
  } catch (e) {
    console.warn("[auth] no se pudo crear el customToken:", e.message);
    return null;
  }
};

const authenticateUser = async (req, res) => {
  try {
    const { email, password } = req.body;

    // Validar que se proporcione el email y la contraseña
    if (!email || !password) {
      return res
        .status(400)
        .send({ message: "Email y contraseña son requeridos" });
    }

    // Autenticar al usuario con Firebase
    const userCredential = await signInWithEmailAndPassword(
      auth,
      email,
      password
    );
    const user = userCredential.user;

    // Verificar si el usuario está autenticado
    if (!user) {
      return res.status(404).send({ message: "Usuario no encontrado" });
    }

    // La ficha de Usuarios de ESTA cuenta (la misma que reconoce la
    // seguridad de la API; nunca por correo: ver fichaDeCuenta).
    const { ficha, varias } = await fichaDeCuenta(db, user.uid);
    if (ficha) {
      return res.status(200).send({
        message: "Usuario autenticado exitosamente",
        userData: { ...ficha.data(), uid: ficha.id },
        customToken: await crearTokenSesion(user.uid),
      });
    }
    if (varias) {
      console.warn(`[login] varias fichas activas vinculadas a la misma cuenta (uid ${user.uid})`);
    }

    // Sin ficha en Usuarios: personal registrado en "Admins" (por correo; esa
    // colección solo la escribe el personal).
    const resultAdmin = await db
      .collection("Admins")
      .where("email", "==", email)
      .get();

    if (resultAdmin.empty) {
      return res.status(404).send({
        message: "Usuario no encontrado ni en Usuarios ni en Admins",
      });
    }
    const adminDoc = resultAdmin.docs[0];
    return res.status(200).send({
      message: "Usuario autenticado exitosamente como Admin",
      userData: { uid: adminDoc.id, ...adminDoc.data() }, // como antes
      customToken: await crearTokenSesion(user.uid),
    });
  } catch (error) {
    // Manejo de errores
    console.error("Error al autenticar al usuario:", error);
    if (error.code === "auth/user-not-found") {
      return res.status(404).send({
        message: "Usuario no encontrado en Firebase Authentication",
      });
    } else if (error.code === "auth/wrong-password") {
      return res.status(401).send({
        message: "Contraseña incorrecta",
      });
    } else {
      return res.status(500).send({
        message: "Error al autenticar al usuario",
        error: error.message, // Incluir detalles para depuración
      });
    }
  }
};

const getUserByUid = async (req, res) => {
  try {
    // Obtener el UID desde los parámetros de la URL
    const { uid } = req.body;

    console.log(uid);

    // Buscar el documento del usuario con el UID en la colección "Usuarios"
    const userDoc = await db.collection("Usuarios").doc(uid).get();

    // Verificar si el documento existe
    if (userDoc.exists) {
      console.log("Existe");
      // Si el documento existe, devolver los datos del usuario
      let userData = limpiarUsuarioPublico(userDoc.data(), req.sesion, uid);
      // La selfie se abre con un enlace temporal (POST /usuarios/selfieCedula);
      // aquí solo va su ruta, y no a un certificador de otra zona.
      if (userData && userData.selfieCedula && req.sesion && esCertificador(req.sesion) &&
          (await motivoFueraDeAlcance(req.sesion, uid))) {
        userData = { ...userData };
        delete userData.selfieCedula;
      }
      return res.status(200).send({
        message: "Usuario encontrado",
        // Sin token push ni contraseña para terceros (sí para el dueño y admin).
        userData,
      });
    } else {
      console.log("No Existe");
      // Si el documento no existe, devolver un mensaje de error
      return res.status(404).send({
        message: "No se encontró el usuario con el UID proporcionado",
      });
    }
  } catch (error) {
    console.error("Error al obtener el usuario por UID:", error);
    console.log("Dio errro");
    res.status(500).send("Error al obtener el usuario");
  }
};


const SaveTallerAll = async (req, res) => {
  try {
    const { uid, base64 } = req.body || {};

    // Verificar que el UID no esté vacío
    if (!uid) {
      return res.status(400).send({ message: "El UID es obligatorio." });
    }
    if (esCuentaAjena(req.sesion, uid, esStaff)) {
      return res.status(403).send({ message: "No tienes permiso para esta acción." });
    }
    const imageTodelete = fotoPropiaParaBorrar(uid, req.body.imageTodelete);

    // Solo los campos del perfil (ver camposUsuario.js). Editar el perfil
    // devuelve el taller a revisión, como hasta ahora; ningún otro estatus
    // puede llegar desde la app.
    const datos = soloPermitidos(req.body, CAMPOS_PERFIL_TALLER);
    const negocioP = require('./perfilNegocio');
    const datosNegocio = negocioP.limpiarDatosNegocio(datos);
    if (datosNegocio.error) {
      return res.status(400).send({ message: datosNegocio.error });
    }
    Object.assign(datos, datosNegocio.campos);
    if (Object.prototype.hasOwnProperty.call(datos, "cedula")) {
      const fichaAntes = (await db.collection("Usuarios").doc(uid).get()).data() || {};
      const bloqueo = negocioP.cambioDeCedulaBloqueado(fichaAntes, datos);
      if (bloqueo) return res.status(400).send({ message: bloqueo });
    }
    if (Object.prototype.hasOwnProperty.call(req.body, "status")) {
      datos.status = "En espera por aprobación";
    }

    const getLastImageIndex = () => {
      return new Promise((resolve, reject) => {
        const prefix = `profileImages/${uid}`;
        bucket.getFiles({ prefix })
          .then(([files]) => {
            let maxIndex = 0;
            files.forEach(file => {
              const match = file.name.match(/(\d+)\.jpg$/);
              if (match) {
                const index = parseInt(match[1], 10);
                if (index > maxIndex) {
                  maxIndex = index;
                }
              }
            });
            resolve(maxIndex);
          })
          .catch(error => {
            reject(error);
          });
      });
    };

    const processImage = (index) => {
      return new Promise((resolve, reject) => {
        if (base64 && base64.trim() !== '') {
          const newFileName = `profileImages/${uid}_${index + 1}.jpg`;
          const buffer = Buffer.from(base64, 'base64');
          const file = bucket.file(newFileName);

          // Subir la nueva imagen
          file.save(buffer, {
            metadata: { contentType: 'image/jpeg' },
            public: true,
            validation: 'md5'
          })
            .then(() => {
              const imageUrl = `https://storage.googleapis.com/${bucket.name}/${newFileName}`;
              datos.image_perfil = imageUrl;
              resolve();
            })
            .catch(error => {
              console.error("Error al guardar la nueva imagen:", error);
              reject(error);
            });
        } else {
          resolve();
        }
      });
    };

    const clearOldImageField = () => {
      return new Promise((resolve, reject) => {
        if (base64 && base64.trim() !== '' && imageTodelete && imageTodelete.trim() !== '') {
          db.collection("Usuarios").doc(uid).update({ image_perfil: admin.firestore.FieldValue.delete() })
            .then(() => resolve())
            .catch(error => reject(error));
        } else {
          resolve();
        }
      });
    };

    const deleteOldImage = () => {
      return new Promise((resolve, reject) => {
        if (base64 && base64.trim() !== '' && imageTodelete && imageTodelete.trim() !== '') {
          const file = bucket.file(`profileImages/${imageTodelete}`);
          file.delete()
            .then(() => resolve())
            .catch(error => {
              if (error.code === 404) {
                resolve(); // Resolver incluso si no se encuentra la imagen a eliminar
              } else {
                console.error("Error al eliminar la imagen anterior:", error);
                reject(error);
              }
            });
        } else {
          resolve();
        }
      });
    };

    // Secuencia de ejecución de promesas
    getLastImageIndex()
      .then(index => {
        if (base64 && base64.trim() !== '') {
          return clearOldImageField()
            .then(() => deleteOldImage())
            .then(() => processImage(index));
        } else {
          return processImage(index);
        }
      })
      .then(() => db.collection("Usuarios").doc(uid).set(datos, { merge: true }))
      .then(() => {
        // Responder con el ID del documento creado y un mensaje de éxito
        res.status(201).send({ message: "Usuario actualizado con éxito", uid: uid });
      })
      .catch(error => {
        console.error("Error al guardar el usuario:", error);

        // Manejar errores específicos
        if (error.code === "permission-denied") {
          res.status(403).send({ message: "Permisos insuficientes para guardar el usuario." });
        } else if (error.code === "not-found") {
          res.status(404).send({ message: "Usuario no encontrado." });
        } else {
          // Error general
          res.status(500).send({ message: "Error al guardar el usuario", error: error.message });
        }
      });
  } catch (error) {
    console.error("Error al guardar el usuario:", error);

    // Manejar errores específicos
    if (error.code === "permission-denied") {
      return res.status(403).send({ message: "Permisos insuficientes para guardar el usuario." });
    } else if (error.code === "not-found") {
      return res.status(404).send({ message: "Usuario no encontrado." });
    }

    // Error general
    res.status(500).send({ message: "Error al guardar el usuario", error: error.message });
  }
};

const TALLER_DOC_FIELD_PATHS = {
  rifIdFiscal: (uid, ext) => `documents/${uid}/rifIdFiscal.${ext}`,
  permisoOperacion: (uid, ext) => `documents/${uid}/permisoOperacion.${ext}`,
  logotipoNegocio: (uid, ext) => `businessImages/${uid}/logotipoNegocio.${ext}`,
  fotoFrenteTaller: (uid, ext) => `businessImages/${uid}/fotoFrenteTaller.${ext}`,
  fotoInternaTaller: (uid, ext) => `businessImages/${uid}/fotoInternaTaller.${ext}`,
  // Privada (carpeta documents/): solo el negocio y el personal. La selfie
  // con cédula va aparte (selfieCedula.js).
  fotoEquipo: (uid, ext) => `documents/${uid}/fotoEquipo.${ext}`,
};

/**
 * Foto en base64 (o data URL) → {buffer, ext, contentType}; null si no es
 * una imagen reconocible (JPEG, PNG o WebP).
 */
const fotoDeBase64 = (raw) => {
  const t = typeof raw === "string" ? raw.trim() : "";
  if (!t) return null;
  const dataUrl = parseDataUrlBase64(t);
  let buffer;
  if (dataUrl) buffer = Buffer.from(dataUrl.base64, "base64");
  else if (looksLikeRawBase64(t)) buffer = Buffer.from(t.replace(/\s/g, ""), "base64");
  else return null;
  const tipo = buffer && buffer.length ? sniffBufferType(buffer) : null;
  if (!tipo || !["jpg", "png", "webp"].includes(tipo.ext)) return null;
  return { buffer, ...tipo };
};

const isWebOrGsUrl = (s) => {
  const t = String(s).trim();
  return /^https?:\/\//i.test(t) || /^gs:\/\//i.test(t);
};

const parseDataUrlBase64 = (s) => {
  const t = String(s).trim();
  const m = t.match(/^data:([^;]+);base64,(.+)$/is);
  if (!m) return null;
  return { contentType: m[1].trim(), base64: m[2].replace(/\s/g, "") };
};

const looksLikeRawBase64 = (s) => {
  const t = String(s).trim();
  if (!t || isWebOrGsUrl(t) || /^data:/i.test(t)) return false;
  if (t.length < 80) return false;
  const clean = t.replace(/\s/g, "");
  return /^[A-Za-z0-9+/]+=*$/.test(clean);
};

const extAndContentType = (mime) => {
  const m = String(mime || "").toLowerCase();
  if (m.includes("pdf")) return { ext: "pdf", contentType: "application/pdf" };
  if (m.includes("png")) return { ext: "png", contentType: "image/png" };
  if (m.includes("webp")) return { ext: "webp", contentType: "image/webp" };
  if (m.includes("gif")) return { ext: "gif", contentType: "image/gif" };
  return { ext: "jpg", contentType: "image/jpeg" };
};

// Detecta el tipo REAL del archivo por sus magic bytes (más confiable que el mime declarado).
const sniffBufferType = (buffer) => {
  if (!buffer || buffer.length < 4) return null;
  if (buffer.slice(0, 4).toString("ascii") === "%PDF")
    return { ext: "pdf", contentType: "application/pdf" };
  if (buffer[0] === 0xff && buffer[1] === 0xd8)
    return { ext: "jpg", contentType: "image/jpeg" };
  if (buffer[0] === 0x89 && buffer[1] === 0x50)
    return { ext: "png", contentType: "image/png" };
  if (buffer.slice(0, 4).toString("ascii") === "GIF8")
    return { ext: "gif", contentType: "image/gif" };
  if (
    buffer.slice(0, 4).toString("ascii") === "RIFF" &&
    buffer.slice(8, 12).toString("ascii") === "WEBP"
  )
    return { ext: "webp", contentType: "image/webp" };
  return null;
};

// Sube un documento del taller detectando su tipo real (PDF/imagen). Acepta data URL o base64 crudo.
const uploadTallerDoc = async (uid, fieldName, base64Raw) => {
  const pathFn = TALLER_DOC_FIELD_PATHS[fieldName];
  if (!pathFn) return "";

  let buffer;
  let mimeHint = "";
  const dataUrl = parseDataUrlBase64(base64Raw);
  if (dataUrl) {
    buffer = Buffer.from(dataUrl.base64, "base64");
    mimeHint = dataUrl.contentType || "";
  } else {
    buffer = Buffer.from(String(base64Raw || "").replace(/\s/g, ""), "base64");
  }
  if (!buffer || !buffer.length) return "";

  // Magic bytes = fuente de verdad; si no se reconoce, usa el mime del data URL; si no, jpg.
  const { ext, contentType } = sniffBufferType(buffer) || extAndContentType(mimeHint);
  const storagePath = pathFn(uid, ext);
  // RIF y permiso de operación: privados. Logo y fotos del taller: públicos.
  if (esRutaSensible(storagePath)) return subirArchivoPrivado(storagePath, buffer, contentType);
  await uploadBufferToPath(storagePath, buffer, contentType);
  return `https://storage.googleapis.com/${bucket.name}/${storagePath}`;
};

const uploadBufferToPath = (path, buffer, contentType) => {
  const file = bucket.file(path);
  return file.save(buffer, {
    metadata: { contentType },
    public: true,
    validation: "md5",
  });
};

/**
 * URL o gs:// se dejan igual; data:...;base64,... o base64 largo → Storage → URL;
 * texto corto (p. ej. RIF) se guarda tal cual.
 */
const resolveTallerDocumentacionField = async (uid, fieldName, value) => {
  const raw = value ?? "";
  const trimmed =
    typeof raw === "string" ? raw.trim() : String(raw).trim();
  if (trimmed === "") return "";

  if (isWebOrGsUrl(trimmed)) return trimmed;

  const dataUrl = parseDataUrlBase64(trimmed);
  let buffer;
  let mimeHint = "image/jpeg";
  if (dataUrl) {
    buffer = Buffer.from(dataUrl.base64, "base64");
    mimeHint = dataUrl.contentType || "image/jpeg";
  } else if (looksLikeRawBase64(trimmed)) {
    buffer = Buffer.from(trimmed.replace(/\s/g, ""), "base64");
  } else {
    return trimmed;
  }

  const pathFn = TALLER_DOC_FIELD_PATHS[fieldName];
  if (!pathFn) return trimmed;

  // Tipo real por magic bytes (PDF/PNG/JPEG/...); si no se reconoce, por el mime del data URL.
  const { ext, contentType } = sniffBufferType(buffer) || extAndContentType(mimeHint);
  const storagePath = pathFn(uid, ext);
  // RIF y permiso de operación: privados. Logo y fotos del taller: públicos.
  if (esRutaSensible(storagePath)) return subirArchivoPrivado(storagePath, buffer, contentType);
  await uploadBufferToPath(storagePath, buffer, contentType);
  return `https://storage.googleapis.com/${bucket.name}/${storagePath}`;
};

const UpdateTallerUsuarioDocs = async (req, res) => {
  try {
    const cuerpo = req.body || {};
    const { uid, base64 } = cuerpo;

    if (!uid) {
      return res.status(400).send({ message: "El UID es obligatorio." });
    }
    if (esCuentaAjena(req.sesion, uid, esStaff)) {
      return res.status(403).send({ message: "No tienes permiso para esta acción." });
    }
    const imageTodelete = fotoPropiaParaBorrar(uid, cuerpo.imageTodelete);

    // Solo perfil y documentos (ver camposUsuario.js). El estatus lo decide
    // el servidor más abajo.
    const payload = soloPermitidos(
      cuerpo,
      [...CAMPOS_PERFIL_TALLER, ...CAMPOS_DOCUMENTOS_TALLER],
      { documentos: CAMPOS_DOCUMENTOS_TALLER },
    );
    const negocio = require('./perfilNegocio');
    const datosNegocio = negocio.limpiarDatosNegocio(payload);
    if (datosNegocio.error) {
      return res.status(400).send({ message: datosNegocio.error });
    }
    Object.assign(payload, datosNegocio.campos);
    const fichaAntes = (await db.collection("Usuarios").doc(uid).get()).data() || {};
    const cedulaBloqueada = negocio.cambioDeCedulaBloqueado(fichaAntes, payload);
    if (cedulaBloqueada) {
      return res.status(400).send({ message: cedulaBloqueada });
    }

    // Selfie con la cédula: una foto nueva se sube con nombre propio y la
    // anterior queda para borrar; la ruta ya guardada no cambia nada; "" la
    // quita. Cualquier otra cosa (p. ej. un enlace) se rechaza.
    if (Object.prototype.hasOwnProperty.call(payload, "selfieCedula")) {
      const selfie = require("./selfieCedula");
      const pedida = String(payload.selfieCedula ?? "").trim();
      const anterior = fichaAntes.selfieCedula;
      if (pedida === (anterior || "")) {
        delete payload.selfieCedula;
      } else if (pedida === "") {
        payload.selfieCedula = "";
        if (selfie.esRutaSelfie(uid, anterior)) Object.assign(payload, selfie.marcarParaBorrar(anterior));
      } else {
        const foto = fotoDeBase64(pedida);
        if (!foto) {
          return res.status(400).send({ message: "La selfie con tu cédula debe ser una foto (JPG o PNG)." });
        }
        payload.selfieCedula = await selfie.subirSelfie(uid, foto.buffer, foto);
        payload.selfie_subida_en = new Date();
        if (selfie.esRutaSelfie(uid, anterior)) Object.assign(payload, selfie.marcarParaBorrar(anterior));
      }
    }

    // Misma lógica que SaveTallerAll para foto de perfil (base64 / imageTodelete), sobre `payload`.
    const getLastImageIndex = () =>
      new Promise((resolve, reject) => {
        const prefix = `profileImages/${uid}`;
        bucket
          .getFiles({ prefix })
          .then(([files]) => {
            let maxIndex = 0;
            files.forEach((file) => {
              const match = file.name.match(/(\d+)\.jpg$/);
              if (match) {
                const index = parseInt(match[1], 10);
                if (index > maxIndex) maxIndex = index;
              }
            });
            resolve(maxIndex);
          })
          .catch(reject);
      });

    const processImage = (index) =>
      new Promise((resolve, reject) => {
        if (base64 && base64.trim() !== "") {
          const newFileName = `profileImages/${uid}_${index + 1}.jpg`;
          const buffer = Buffer.from(base64, "base64");
          const file = bucket.file(newFileName);
          file
            .save(buffer, {
              metadata: { contentType: "image/jpeg" },
              public: true,
              validation: "md5",
            })
            .then(() => {
              payload.image_perfil = `https://storage.googleapis.com/${bucket.name}/${newFileName}`;
              resolve();
            })
            .catch((error) => {
              console.error("Error al guardar la nueva imagen:", error);
              reject(error);
            });
        } else {
          resolve();
        }
      });

    const clearOldImageField = () =>
      new Promise((resolve, reject) => {
        if (
          base64 &&
          base64.trim() !== "" &&
          imageTodelete &&
          imageTodelete.trim() !== ""
        ) {
          db.collection("Usuarios")
            .doc(uid)
            .update({ image_perfil: admin.firestore.FieldValue.delete() })
            .then(() => resolve())
            .catch(reject);
        } else {
          resolve();
        }
      });

    const deleteOldImage = () =>
      new Promise((resolve, reject) => {
        if (
          base64 &&
          base64.trim() !== "" &&
          imageTodelete &&
          imageTodelete.trim() !== ""
        ) {
          const file = bucket.file(`profileImages/${imageTodelete}`);
          file
            .delete()
            .then(() => resolve())
            .catch((error) => {
              if (error.code === 404) {
                resolve();
              } else {
                console.error("Error al eliminar la imagen anterior:", error);
                reject(error);
              }
            });
        } else {
          resolve();
        }
      });

    const index = await getLastImageIndex();
    if (base64 && base64.trim() !== "") {
      await clearOldImageField();
      await deleteOldImage();
    }
    await processImage(index);

    const keys = [
      "rifIdFiscal",
      "permisoOperacion",
      "logotipoNegocio",
      "fotoFrenteTaller",
      "fotoInternaTaller",
    ];

    // Req. 003: si llega un documento RIF nuevo (no la URL ya guardada), se revisa.
    const rifNuevo = String(payload.rifIdFiscal ?? "").trim();
    if (rifNuevo && !/^https?:\/\//i.test(rifNuevo)) {
      let rifDeclarado = payload.rif;
      let nombreDeclarado = payload.nombre;
      if (!rifDeclarado) {
        const actual = await db.collection("Usuarios").doc(uid).get();
        rifDeclarado = actual.exists ? actual.data().rif : "";
        nombreDeclarado = nombreDeclarado || (actual.exists ? actual.data().nombre : "");
      }
      payload.rif_verificacion = await verificarRifSeguro({
        base64: rifNuevo,
        rif: rifDeclarado,
        nombre: nombreDeclarado,
      });
    }

    // Solo los documentos que vienen en la petición. Antes un documento que no
    // venía se guardaba vacío y borraba el que ya estaba.
    const resolved = await Promise.all(
      keys
        .filter((k) => Object.prototype.hasOwnProperty.call(payload, k))
        .map((k) =>
          resolveTallerDocumentacionField(uid, k, payload[k] ?? "").then((v) => [
            k,
            v,
          ])
        )
    );

    resolved.forEach(([k, v]) => {
      payload[k] = v;
    });

    // Foto del equipo: solo si viene (si no, se conserva la guardada).
    if (Object.prototype.hasOwnProperty.call(payload, "fotoEquipo")) {
      payload.fotoEquipo = await resolveTallerDocumentacionField(uid, "fotoEquipo", String(payload.fotoEquipo ?? "").trim());
    }

    delete payload.base64;
    delete payload.imageTodelete;

    Object.keys(payload).forEach((k) => {
      if (payload[k] === undefined) delete payload[k];
    });

    // Pasa a revisión cuando, con lo guardado más lo que llega, ya tiene
    // todo lo que pide su caso (misma regla que en el registro).
    if (fichaAntes.status === 'En espera de documentos') {
      const combinada = { ...fichaAntes, ...payload };
      if (!negocio.faltantesParaRevision(combinada).length) {
        payload.status = 'En espera por aprobación';
      }
    }

    await db.collection("Usuarios").doc(uid).set(payload, { merge: true });

    return res
      .status(201)
      .send({ message: "Usuario actualizado con éxito", uid });
  } catch (error) {
    console.error("Error al actualizar documentación del taller:", error);

    if (error.code === "permission-denied") {
      return res
        .status(403)
        .send({ message: "Permisos insuficientes para guardar el usuario." });
    }
    if (error.code === "not-found") {
      return res.status(404).send({ message: "Usuario no encontrado." });
    }

    return res.status(500).send({
      message: "Error al guardar el usuario",
      error: error.message,
    });
  }
};

const restorePass = async (req, res) => {
  const { email } = req.body;

  if (!email) {
    return res.status(400).json({ message: "El campo email es obligatorio" });
  }

  try {
    // Genera link de restablecimiento de contraseña
    const link = await admin.auth().generatePasswordResetLink(email);

    if (!link || typeof link !== 'string') {
      throw new Error("No se pudo generar el link de restablecimiento");
    }

    // HTML con enlace seguro
    const htmlContent = `
      <div style="font-family: 'Segoe UI', sans-serif; max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 10px rgba(0,0,0,0.1); overflow: hidden;">
        <div style="background-color: #1e3a8a; padding: 40px 30px; text-align: center;">
          <h1 style="color: #ffffff; margin: 0; font-size: 28px; font-weight: 600;">Restablecer Contraseña</h1>
        </div>
        <div style="padding: 40px 30px;">
          <h2 style="color: #1e40af; margin: 0 0 20px 0; font-size: 24px; font-weight: 500;">Hola,</h2>
          <p style="color: #000000; line-height: 1.6; margin: 0 0 20px 0; font-size: 16px;">
            Hemos recibido una solicitud para restablecer la contraseña de tu cuenta.
          </p>
          <p style="color: #000000; line-height: 1.6; margin: 0 0 30px 0; font-size: 16px;">
            Usa el siguiente enlace para cambiar tu contraseña:
          </p>
          <div style="background-color: #dbeafe; border: 2px solid #3b82f6; border-radius: 6px; padding: 20px; margin: 30px 0; text-align: center;">
            <p style="color: #1d4ed8; text-decoration: underline; font-weight: 600; font-size: 16px; word-break: break-all; line-height: 1.4;">
              ${String(link)}
            </p>
          </div>
          <p style="color: #3730a3; font-size: 14px; line-height: 1.5; margin: 30px 0 0 0; text-align: center;">
            Si no solicitaste este cambio, puedes ignorar este mensaje de forma segura.
          </p>
        </div>
        <div style="background-color: #eff6ff; padding: 20px 30px; text-align: center; border-top: 1px solid #bfdbfe;">
          <p style="color: #3730a3; font-size: 12px; margin: 0; line-height: 1.4;">
            Este enlace expirará en 24 horas por motivos de seguridad.
          </p>
        </div>
      </div>
    `;

    // Enviar email
    await sendEmail(email, htmlContent, 'Restablecer contraseña');

    res.status(200).json({ message: "Si el correo existe, se enviará un enlace para restablecer la contraseña" });

  } catch (error) {
    console.error("❌ Error generando link:", error);
    res.status(500).json({ message: "Hubo un error al procesar la solicitud" });
  }
};



const esTallerEliminado = (usuario) =>
  String(usuario?.status ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") === "eliminado";

// Alcance del certificador: ver services/alcanceCertificador.js.
const {
  esCertificador,
  zonasDeFicha,
  zonasDelCertificador,
  alAlcanceDelCertificador,
  motivoFueraDeAlcance,
} = require("./alcanceCertificador");

const getTalleres = async (req, res) => {
  try {

    let { todos } = req.body;
    let zonasCert = null;
    if (esCertificador(req.sesion)) {
      // Solo pendientes, y solo de su zona: se ignora `todos`.
      todos = false;
      zonasCert = (await zonasDelCertificador(req.sesion)).zonas;
      if (zonasCert.length === 0) return res.send([]);
    }
    // El filtro de estado se valida antes de consultar. Un certificador sin
    // estado asignado manda `estado: null` (o "" o []): no es un error, pero
    // tampoco le abre los talleres de todo el país; recibe una lista vacía.
    // Antes respondía 400 y la app lo mostraba como «Revisa tu conexión».
    // Si el campo no llega (panel, versiones antiguas), no se filtra.
    const crudo = req.body.estado;
    let estado;
    if (crudo === undefined) {
      estado = undefined;
    } else if (crudo === null || typeof crudo === "string") {
      estado = String(crudo || "").trim();
      if (!estado) return res.send([]);
    } else if (Array.isArray(crudo)) {
      if (!crudo.every((e) => typeof e === "string")) {
        return res.status(400).send("El parámetro 'estado' debe ser un string o un array de strings.");
      }
      estado = crudo.map((e) => e.trim()).filter(Boolean);
      if (estado.length === 0) return res.send([]);
    } else {
      return res.status(400).send("El parámetro 'estado' debe ser un string o un array de strings.");
    }

    // Por defecto solo los negocios por atender (lo que esperan las versiones
    // anteriores de la app). Con `todos: true` (certificador, 1.4.9+) llegan
    // todos los estatus para poder filtrarlos: Aprobado, Rechazado, etc.
    let query = db.collection("Usuarios").where("typeUser", "==", "Taller");
    if (todos !== true) {
      query = query.where("status", "in", ["En espera por aprobación", "En espera de documentos"]);
    }

    const result = await query.get();

    if (result.empty && (todos === true || zonasCert)) {
      return res.send([]);
    }
    if (result.empty) {
      return res
        .status(404)
        .send('No se encontraron usuarios con el tipo "Taller"');
    }

    let usuarios = result.docs.map((doc) => doc.data());

    // Los negocios dados de baja (status "Eliminado", p. ej. los de la
    // depuración del 20 nov 2026) no se muestran al certificador: solo se
    // ocultan, el documento sigue en Usuarios.
    if (todos === true) {
      usuarios = usuarios.filter((usuario) => !esTallerEliminado(usuario));
    }

    if (zonasCert) {
      usuarios = usuarios.filter((usuario) => alAlcanceDelCertificador(usuario, zonasCert));
    }

    // Filtrar en memoria según el estado
    if (Array.isArray(estado)) {
      // Filtrar los usuarios cuyo estado esté en el array
      usuarios = usuarios.filter(usuario => estado.includes(usuario.estado));
    } else if (typeof estado === "string") {
      // Filtrar los usuarios con ese estado específico
      usuarios = usuarios.filter(usuario => usuario.estado === estado);
    }

    res.send(usuarios);
  } catch (error) {
    console.error("Error al obtener usuarios:", error);
    res.status(500).send("Error al obtener usuarios");
  }
};

// --- Requerimiento 001 (puntos 6 y 7) ---------------------------------------
// Dias por defecto del plan gratis cuando el documento del plan no trae vigencia.
const PLAN_GRATIS_DIAS_POR_DEFECTO = 5;
const MS_POR_DIA = 24 * 60 * 60 * 1000;

// Punto 7: al aprobar el comercio, todos sus servicios pasan a estatus true.
const activarServiciosDelTaller = async (tallerId) => {
  const snap = await db
    .collection("Servicios")
    .where("uid_taller", "==", tallerId)
    .get();

  if (snap.empty) return { total: 0, encendidos: 0 };

  // Req. 006: al aprobar se publican solo los que permite el plan (antes se
  // publicaban todos y el plan GRATIS quedaba con más de 5). Primero los que
  // ya estaban publicados y luego los más antiguos.
  const fecha = (d) => {
    const v = (d.data() || {}).createdAt || (d.data() || {}).fecha_creacion;
    return v && typeof v.toMillis === "function" ? v.toMillis() : 0;
  };
  const docs = [...snap.docs].sort(
    (a, b) => ((b.data() || {}).estatus === true) - ((a.data() || {}).estatus === true) || fecha(a) - fecha(b)
  );
  let limite = docs.length;
  try {
    const userSnap = await db.collection("Usuarios").doc(tallerId).get();
    const total = await totalDelPlan(userSnap.exists ? (userSnap.data() || {}).subscripcion_actual : null);
    if (total != null) limite = Math.min(docs.length, total);
  } catch (e) {
    console.error("activarServiciosDelTaller cupo:", e && e.message);
  }
  let encendidos = 0;

  for (let i = 0; i < docs.length; i += 400) {
    const batch = db.batch();
    docs.slice(i, i + 400).forEach((d, j) => {
      const publicar = i + j < limite;
      if (publicar && (d.data() || {}).estatus !== true) encendidos += 1;
      batch.update(d.ref, publicar ? { estatus: true, lastActive: true } : { estatus: false });
    });
    await batch.commit();
  }

  return { total: docs.length, encendidos, publicados: limite };
};

// Punto 6: los dias del plan no corren hasta que el negocio este aprobado.
// AsociarPlan deja la suscripcion con pendiente_inicio true y sin fechas;
// aqui se arranca el reloj.
const arrancarVigenciaPlan = async (tallerId) => {
  const userRef = db.collection("Usuarios").doc(tallerId);
  const userSnap = await userRef.get();
  if (!userSnap.exists) return { arrancado: false, motivo: "usuario_inexistente" };

  const sub = (userSnap.data() || {}).subscripcion_actual;
  if (!sub) return { arrancado: false, motivo: "sin_suscripcion" };

  // Si ya tiene fechas y no quedo marcada como pendiente, no se toca.
  if (sub.fecha_inicio && sub.pendiente_inicio !== true) {
    return { arrancado: false, motivo: "ya_iniciada" };
  }

  const dias = parseInt(sub.vigencia, 10) || PLAN_GRATIS_DIAS_POR_DEFECTO;
  const inicio = admin.firestore.Timestamp.now();
  const fin = admin.firestore.Timestamp.fromMillis(
    inicio.toMillis() + dias * MS_POR_DIA
  );

  await userRef.update({
    "subscripcion_actual.fecha_inicio": inicio,
    "subscripcion_actual.fecha_fin": fin,
    "subscripcion_actual.pendiente_inicio": false,
  });

  // Espejo en la coleccion Subscripciones.
  const pendientes = await db
    .collection("Subscripciones")
    .where("taller_uid", "==", tallerId)
    .where("pendiente_inicio", "==", true)
    .get();

  if (!pendientes.empty) {
    const batch = db.batch();
    pendientes.docs.forEach((d) => {
      batch.update(d.ref, {
        fecha_inicio: inicio,
        fecha_fin: fin,
        pendiente_inicio: false,
      });
    });
    await batch.commit();
  }

  return { arrancado: true, dias };
};

// Se ejecuta una sola vez, cuando el certificador aprueba el comercio.
const activarComercioTrasAprobacion = async (uid) => {
  const tallerId = String(uid || "").trim();
  if (!tallerId) return;

  try {
    const servicios = await activarServiciosDelTaller(tallerId);
    // Publicar un servicio consume un cupo del plan (igual que al publicarlo a
    // mano). Antes la aprobación publicaba todo sin descontar, y el taller
    // quedaba con más servicios publicados que los que su plan permite.
    await sincronizarCupo(tallerId);
    const plan = await arrancarVigenciaPlan(tallerId);
    console.log("activarComercioTrasAprobacion", tallerId, servicios, plan);
  } catch (e) {
    // No debe tumbar la aprobacion del taller.
    console.error("activarComercioTrasAprobacion:", e && e.message);
  }
};

const actualizarStatusUsuario = async (req, res) => {
  try {
    // Obtener el UID y el nuevo estado desde el cuerpo de la solicitud
    const { uid, nuevoStatus, certificador_nombre, certificador_key, motivoRechazo } = req.body;

    // Verificar que se haya proporcionado un UID y un nuevo estado
    if (!uid || !nuevoStatus) {
      return res.status(400).send({
        message: "El UID y el nuevo estado son requeridos",
      });
    }

    // Construir el objeto de actualización
    const updateData = {
      status: nuevoStatus,
      certificador_nombre,
      certificador_key,
    };

    // Un certificador solo decide (aprobar o rechazar) sobre un negocio que
    // está esperando revisión en su zona; nunca sobre uno ya aprobado o de
    // otra zona. Y queda registrado con su identidad real, no con la que
    // llegue en el envío.
    let esCert = false;
    if (esCertificador(req.sesion)) {
      if (typeof uid !== "string" || !["Aprobado", "Rechazado"].includes(nuevoStatus)) {
        return res.status(400).send({ message: "La decisión no es válida." });
      }
      esCert = true;
    }

    // Incluir motivo de rechazo solo cuando aplica
    if (nuevoStatus === 'Rechazado' && motivoRechazo) {
      updateData.motivoRechazo = motivoRechazo;
    }
    // Resultado de la revisión de identidad: queda guardado aunque la selfie
    // se borre a los 30 días.
    // Se guarda con la cédula y la selfie que se revisaron: una cédula
    // distinta o una selfie nueva necesitan otra revisión.
    const revision = (ficha) => ({
      resultado: nuevoStatus,
      fecha: new Date(),
      cedula: typeof ficha.cedula === "string" ? ficha.cedula : "",
      selfie: typeof ficha.selfieCedula === "string" ? ficha.selfieCedula : "",
    });
    const decide = nuevoStatus === "Aprobado" || nuevoStatus === "Rechazado";
    // La app (1.4.16+) manda la cédula y la selfie que se vieron en pantalla.
    // Si la ficha cambió mientras tanto, no se decide sobre algo no revisado.
    const { cedula_revisada, selfie_revisada } = req.body || {};
    const cambioSinRevisar = (ficha) =>
      (typeof cedula_revisada === "string" && cedula_revisada !== (ficha.cedula || "")) ||
      (typeof selfie_revisada === "string" && selfie_revisada !== (ficha.selfieCedula || ""));
    const CAMBIO = { message: "La ficha cambió mientras la revisabas. Ábrela de nuevo antes de decidir.", codigo: "FICHA_CAMBIO" };

    if (esCert) {
      // Comprobación y cambio en una sola operación: si dos certificadores
      // deciden a la vez sobre el mismo negocio, solo vale la primera. La zona
      // y el nombre del certificador se leen aquí mismo, de su ficha.
      const ref = db.collection("Usuarios").doc(uid);
      const refCert = db.collection("Usuarios").doc(String(req.sesion.uid));
      const permitido = await db.runTransaction(async (t) => {
        const { zonas, nombre } = zonasDeFicha(await t.get(refCert));
        const snap = await t.get(ref);
        const taller = snap.exists ? snap.data() || {} : null;
        if (taller && alAlcanceDelCertificador(taller, zonas)) {
          if (decide && cambioSinRevisar(taller)) return "cambio";
          updateData.certificador_key = req.sesion.uid;
          updateData.certificador_nombre = nombre;
          if (decide) updateData.identidad_revisada = revision(taller);
          t.update(ref, updateData);
          return true;
        }
        // Reintento: él mismo ya lo aprobó pero la puesta en marcha (publicar
        // servicios, arrancar el plan) no terminó. No se decide de nuevo;
        // solo se repite la puesta en marcha, que no duplica nada.
        const sub = taller && taller.subscripcion_actual;
        return !!(
          taller && nuevoStatus === "Aprobado" && taller.typeUser === "Taller" &&
          taller.status === "Aprobado" && taller.certificador_key === req.sesion.uid &&
          typeof taller.estado === "string" && zonas.includes(taller.estado.trim()) &&
          sub && sub.pendiente_inicio === true
        );
      });
      if (permitido === "cambio") return res.status(409).send(CAMBIO);
      if (!permitido) {
        return res.status(403).send({ message: "Este negocio no está entre tus pendientes por revisar.", codigo: "SIN_PERMISO" });
      }
    } else {
      // Actualizar el campo 'status' en el documento del usuario. La
      // revisión de identidad se guarda con lo que tiene la ficha en ese
      // mismo instante (lectura y escritura en una transacción).
      const ref = db.collection("Usuarios").doc(uid);
      const resultado = await db.runTransaction(async (t) => {
        const snap = await t.get(ref);
        if (!snap.exists) {
          const e = new Error("no existe");
          e.code = "not-found";
          throw e;
        }
        const ficha = snap.data() || {};
        if (decide && cambioSinRevisar(ficha)) return "cambio";
        t.update(ref, decide ? { ...updateData, identidad_revisada: revision(ficha) } : updateData);
        return "ok";
      });
      if (resultado === "cambio") return res.status(409).send(CAMBIO);
    }

    // Requerimiento 001: al aprobar, encender los servicios y arrancar el plan.
    if (nuevoStatus === "Aprobado") {
      await activarComercioTrasAprobacion(uid);
    }

    // Devolver una respuesta de éxito
    return res.status(200).send({
      message: "El estado del usuario ha sido actualizado exitosamente",
    });
  } catch (error) {
    console.error("Error al actualizar el estado del usuario:", error);
    return res.status(500).send({
      message: "Error al actualizar el estado del usuario",
      error: error.message, // Incluir detalles para depuración
    });
  }
};

const UpdateTaller = async (req, res) => {
  try {
    // Recibir los datos del cliente desde el cuerpo de la solicitud
    const {
      uid,
      nombre,
      rif,
      phone,
      email,
      Direccion,
      RegComercial,
      Caracteristicas,
      Tarifa,
      Experiencia,
      LinkFacebook,
      LinkInstagram,
      LinkTiktok,
      Garantia,
      seguro,
      agenteAutorizado,
    } = req.body;

    // Crear el objeto con los datos que se actualizarán en la colección "Usuarios"
    const updatedUserInfo = {
      uid: uid,
      nombre: nombre == undefined ? "" : nombre,
      rif: rif == undefined ? "" : rif,
      phone: phone == undefined ? "" : phone,
      typeUser: "Taller",
      email: email == undefined ? "" : email,
      Direccion: Direccion == undefined ? "" : Direccion,
      RegComercial: RegComercial == undefined ? "" : RegComercial,
      Caracteristicas: Caracteristicas == undefined ? "" : Caracteristicas,
      Tarifa: Tarifa == undefined ? "" : Tarifa,
      Experiencia: Experiencia == undefined ? "" : Experiencia,
      LinkFacebook: LinkFacebook == undefined ? "" : LinkFacebook,
      LinkInstagram: LinkInstagram == undefined ? "" : LinkInstagram,
      LinkTiktok: LinkTiktok == undefined ? "" : LinkTiktok,
      Garantia: Garantia == undefined ? "" : Garantia,
      seguro: seguro == undefined ? "" : seguro,
      agenteAutorizado:
        agenteAutorizado == undefined ? false : agenteAutorizado,
    };

    // Actualizar el documento en la colección "Usuarios" con el UID proporcionado
    await db.collection("Usuarios").doc(uid).update(updatedUserInfo);

    // Responder con un mensaje de éxito
    res
      .status(200)
      .send({ message: "Usuario actualizado con éxito", uid: uid });
  } catch (error) {
    console.error("Error al actualizar el usuario:", error);

    // En caso de error, responder con el mensaje correspondiente
    res
      .status(500)
      .send({
        message: "Error al actualizar el usuario",
        error: error.message,
      });
  }
};

const UpdateClient = async (req, res) => {
  try {
    // Recibir los datos del cliente desde el cuerpo de la solicitud
    const { uid, Nombre, cedula, phone, email, base64, imageTodelete, estado } = req.body;

    // Modo conductor (COT-0111): un taller usa la app como conductor con su
    // misma cuenta. Este guardado es solo para conductores: si llegara de un
    // taller le cambiaría el tipo de cuenta y el nombre del negocio.
    if (uid) {
      const actual = await db.collection("Usuarios").doc(String(uid)).get();
      if (actual.exists && (actual.data() || {}).typeUser === "Taller") {
        return res.status(409).json({
          error: "Esta cuenta es de un taller. Edita tus datos desde el modo taller.",
        });
      }
    }

    // Crear el objeto que se actualizará en la colección "Usuarios"
    const updatedUserInfo = {
      nombre: Nombre,
      cedula: cedula,
      phone: phone,
      typeUser: "Cliente",
      email: email,
      uid: uid,
      estado: estado,
    };

    const getLastImageIndex = () => {
      return new Promise((resolve, reject) => {
        const prefix = `profileImages/${uid}`;
        bucket.getFiles({ prefix })
          .then(([files]) => {
            let maxIndex = 0;
            files.forEach(file => {
              const match = file.name.match(/(\d+)\.jpg$/);
              if (match) {
                const index = parseInt(match[1], 10);
                if (index > maxIndex) {
                  maxIndex = index;
                }
              }
            });
            resolve(maxIndex);
          })
          .catch(error => {
            reject(error);
          });
      });
    };

    const processImage = (index) => {
      return new Promise((resolve, reject) => {
        if (base64 && base64.trim() !== '') {
          const newFileName = `profileImages/${uid}_${index + 1}.jpg`;
          const buffer = Buffer.from(base64, 'base64');
          const file = bucket.file(newFileName);

          // Subir la nueva imagen
          file.save(buffer, {
            metadata: { contentType: 'image/jpeg' },
            public: true,
            validation: 'md5'
          })
            .then(() => {
              const imageUrl = `https://storage.googleapis.com/${bucket.name}/${newFileName}`;
              updatedUserInfo.image_perfil = imageUrl;
              resolve();
            })
            .catch(error => {
              console.error("Error al guardar la nueva imagen:", error);
              reject(error);
            });
        } else {
          resolve();
        }
      });
    };

    const deleteOldImage = () => {
      return new Promise((resolve, reject) => {
        if (imageTodelete && imageTodelete.trim() !== '') {
          const file = bucket.file(`profileImages/${imageTodelete}`);
          file.delete()
            .then(() => resolve())
            .catch(error => {
              if (error.code === 404) {
                resolve(); // Resolver incluso si no se encuentra la imagen a eliminar
              } else {
                console.error("Error al eliminar la imagen anterior:", error);
                reject(error);
              }
            });
        } else {
          resolve();
        }
      });
    };

    getLastImageIndex()
      .then((index) => processImage(index))
      .then(() => {
        // Eliminar el campo base64 y imageTodelete del cuerpo de la solicitud
        delete req.body.base64;
        delete req.body.imageTodelete;
      })
      .then(() => db.collection("Usuarios").doc(uid).update(updatedUserInfo))
      .then(() => {
        if (imageTodelete && imageTodelete.trim() !== '') {
          return deleteOldImage();
        }
      })
      .then(() => {
        // Responder con un mensaje de éxito
        res.status(200).send({ message: "Usuario actualizado con éxito", uid: uid });
      })
      .catch(error => {
        console.error("Error al actualizar el usuario:", error);

        // Manejar posibles errores en la actualización del documento
        res.status(500).send("Error al actualizar el usuario");
      });
  } catch (error) {
    console.error("Error al actualizar el usuario:", error);

    // Manejar posibles errores en la actualización del documento
    res.status(500).send("Error al actualizar el usuario");
  }
};



const getServicesByTalleruid = async (req, res) => {
  try {
    // Obtener el UID_TALLER desde el cuerpo de la solicitud
    const { uid_taller } = req.body;

    console.log(uid_taller);

    // Buscar en la colección "Servicios" los documentos donde uid_taller coincide
    const servicesSnapshot = await db
      .collection("Servicios")
      .where("uid_taller", "==", uid_taller)
      .get();

    // Verificar si existen documentos con el uid_taller proporcionado
    if (servicesSnapshot.empty) {
      console.log(
        "No se encontraron servicios para el UID_TALLER proporcionado"
      );
      return res.status(404).send({
        message: "No se encontraron servicios para el UID_TALLER proporcionado",
      });
    }

    // Mapear los datos de los documentos encontrados en un array
    const services = servicesSnapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    // Enviar los servicios encontrados
    return res.status(200).send({
      message: "Servicios encontrados",
      services,
    });
  } catch (error) {
    console.error("Error al obtener los servicios por UID_TALLER:", error);
    res.status(500).send("Error al obtener los servicios");
  }
};

const getServiceByUid = async (req, res) => {
  try {
    // Obtener el UID del servicio desde el cuerpo de la solicitud
    const { uid } = req.body;

    console.log("UID del servicio:", uid);

    // Buscar el documento en la colección "Servicios" donde el campo "uid" coincide
    const serviceSnapshot = await db
      .collection("Servicios")
      .doc(uid)
      .get();

    // Verificar si el documento existe
    if (!serviceSnapshot.exists) {
      console.log("No se encontró el servicio con el UID proporcionado");
      return res.status(404).send({
        message: "No se encontró el servicio con el UID proporcionado",
      });
    }

    // Obtener los datos del documento encontrado
    const serviceData = {
      id: serviceSnapshot.id,
      ...serviceSnapshot.data(),
    };

    // Enviar el servicio encontrado
    return res.status(200).send({
      message: "Servicio encontrado",
      service: serviceData,
    });
  } catch (error) {
    console.error("Error al obtener el servicio por UID:", error);
    res.status(500).send("Error al obtener el servicio");
  }
};

const getServicesByTallerUidTrue = async (req, res) => {
  try {
    // Obtener el UID del taller desde el cuerpo de la solicitud
    const { uid } = req.body || {};

    console.log("UID del taller:", uid);

    if (!uid || typeof uid !== "string" || uid.trim() === "") {
      return res.status(400).send({
        message: "El campo uid es requerido.",
      });
    }

    console.log("UID del servicio:", uid);

    // Buscar los servicios del taller
    const serviceSnapshot = await db
      .collection("Servicios")
      .where("uid_taller", "==", uid.trim())
      .where("estatus", "==", true)
      .get();

    // Verificar si hay servicios
    if (serviceSnapshot.empty) {
      console.log("No se encontraron servicios para el UID proporcionado");
      return res.status(404).send({
        message: "No se encontraron servicios para el UID proporcionado",
      });
    }

    // Obtener los datos de los documentos encontrados
    const services = serviceSnapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    // Enviar los servicios encontrados
    return res.status(200).send({
      message: "Servicios encontrados",
      services,
    });
  } catch (error) {
    console.error("Error al obtener el servicio por UID:", error);
    res.status(500).send("Error al obtener el servicio");
  }
};

const getActiveCategories = async (req, res) => {
  try {
    // Consultar la colección "Categorias" donde el campo "estatus" es true
    const categoriesSnapshot = await db
      .collection("Categorias")
      .where("estatus", "==", true)
      .get();

    // Verificar si existen documentos con estatus true
    if (categoriesSnapshot.empty) {
      console.log("No se encontraron categorías activas");
      return res.status(404).send({
        message: "No se encontraron categorías activas",
      });
    }

    // Mapear los datos de los documentos encontrados en un array
    const categories = categoriesSnapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    // Enviar las categorías activas encontradas
    return res.status(200).send({
      message: "Categorías activas encontradas",
      categories,
    });
  } catch (error) {
    console.error("Error al obtener las categorías activas:", error);
    res.status(500).send("Error al obtener las categorías activas");
  }
};

const getSubcategoriesByCategoryUid = async (req, res) => {
  try {
    // Obtener el UID de la categoría desde el cuerpo de la solicitud
    const { uid_categoria } = req.body;

    console.log(`UID de la categoría: ${uid_categoria}`);

    // Referencia a la subcolección "Subcategoría" dentro del documento de la categoría especificada
    const subcategoriesSnapshot = await db
      .collection("Categorias")
      .doc(uid_categoria)
      .collection("Subcategorias")
      .where("estatus", "==", true) // Filtro para obtener solo subcategorías activas
      .get();

    // Verificar si existen documentos en la subcolección
    if (subcategoriesSnapshot.empty) {
      console.log("No se encontraron subcategorías para la categoría proporcionada");
      return res.status(404).send({
        message: "No se encontraron subcategorías para la categoría proporcionada",
      });
    }

    // Mapear los datos de los documentos encontrados en un array
    const subcategories = subcategoriesSnapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    // Enviar las subcategorías encontradas
    return res.status(200).send({
      message: "Subcategorías encontradas",
      subcategories,
    });
  } catch (error) {
    console.error("Error al obtener las subcategorías por UID de categoría:", error);
    res.status(500).send("Error al obtener las subcategorías");
  }
};




// const saveOrUpdateService = async (req, res) => {
//   try {
//     // Obtener los datos del servicio desde el cuerpo de la solicitud
//     const {
//       id,
//       categoria,
//       descripcion,
//       estatus,
//       garantia,
//       nombre_servicio,
//       precio,
//       subcategoria,
//       taller,
//       uid_categoria,
//       uid_servicio,
//       uid_subcategoria,
//       uid_taller,
//       puntuacion,
//       publicOrigin,
//       base64,
//       imageTodelete
//     } = req.body;

//     console.log("Datos del servicio:", req.body);

//     const serviceData = {
//       categoria,
//       descripcion,
//       estatus,
//       garantia,
//       nombre_servicio,
//       precio,
//       subcategoria,
//       taller,
//       uid_categoria,
//       uid_servicio,
//       uid_subcategoria,
//       uid_taller,
//       puntuacion
//     };

//     const getLastImageIndex = (id) => {
//       return new Promise((resolve, reject) => {
//         const prefix = `service_images/${id}_`;
//         bucket.getFiles({ prefix })
//           .then(([files]) => {
//             let maxIndex = 0;
//             files.forEach(file => {
//               const match = file.name.match(/_(\d+)\.jpg$/);
//               if (match) {
//                 const index = parseInt(match[1], 10);
//                 if (index > maxIndex) {
//                   maxIndex = index;
//                 }
//               }
//             });
//             resolve(maxIndex);
//           })
//           .catch(error => {
//             reject(error);
//           });
//       });
//     };

//     const processImage = async (id) => {
//       let imageUrl = '';
//       if (base64 && base64.trim() !== '') {
//         const index = await getLastImageIndex(id);
//         const newFileName = `service_images/${id}_${index + 1}.jpg`;
//         const buffer = Buffer.from(base64, 'base64');
//         const file = bucket.file(newFileName);

//         await file.save(buffer, {
//           metadata: { contentType: 'image/jpeg' },
//           public: true,
//           validation: 'md5'
//         });

//         imageUrl = `https://storage.googleapis.com/${bucket.name}/${newFileName}`;
//         serviceData.image = imageUrl;
//       }
//       return imageUrl;
//     };

//     const deleteOldImage = () => {
//       return new Promise((resolve, reject) => {
//         if (base64 && base64.trim() !== '' && imageTodelete && imageTodelete.trim() !== '') {
//           const file = bucket.file(`service_images/${imageTodelete}`);
//           file.delete()
//             .then(() => resolve())
//             .catch(error => {
//               if (error.code === 404) {
//                 resolve(); // Resolver incluso si no se encuentra la imagen a eliminar
//               } else {
//                 console.error("Error al eliminar la imagen anterior:", error);
//                 reject(error);
//               }
//             });
//         } else {
//           resolve();
//         }
//       });
//     };

//     // Si `id` tiene un valor, editar el documento en la colección "Servicios"
//     if (id) {
//       const serviceRef = db.collection("Servicios").doc(id);
//       const serviceSnapshot = await serviceRef.get();

//       if (!serviceSnapshot.exists) {
//         return res.status(404).send({
//           message: "No se encontró el servicio con el ID proporcionado para actualizar",
//         });
//       }

//       await serviceRef.update(serviceData);
//       console.log("Servicio actualizado:", id);

//       if (serviceData.estatus) {
//         if (!publicOrigin) {
//           const userId = uid_taller;
//           const userRef = db.collection("Usuarios").doc(userId);
//           const userDoc = await userRef.get();

//           if (userDoc.exists) {
//             const userData = userDoc.data();
//             let cantidadServicios = parseInt(userData.subscripcion_actual.cantidad_servicios, 10) || 0;
//             cantidadServicios -= 1;

//             await userRef.update({
//               "subscripcion_actual.cantidad_servicios": cantidadServicios.toString(),
//             });
//           }
//         }

//         const imageUrl = await processImage(id);
//         await deleteOldImage();

//         if (base64 && base64.trim() !== '') {
//           // Actualizar el campo service_image en el documento del servicio solo si el base64 no está vacío ni es nulo
//           await serviceRef.update({ service_image: imageUrl });
//         }

//         return res.status(200).send({
//           message: "Servicio actualizado exitosamente",
//           service: { id, ...serviceData },
//         });
//       } else {
//         if (publicOrigin) {
//           const userId = uid_taller;
//           const userRef = db.collection("Usuarios").doc(userId);
//           const userDoc = await userRef.get();

//           if (userDoc.exists) {
//             const userData = userDoc.data();
//             let cantidadServicios = parseInt(userData.subscripcion_actual.cantidad_servicios, 10) || 0;
//             cantidadServicios += 1;

//             await userRef.update({
//               "subscripcion_actual.cantidad_servicios": cantidadServicios.toString(),
//             });
//           }
//         }

//         const imageUrl = await processImage(id);
//         await deleteOldImage();

//         if (base64 && base64.trim() !== '') {
//           // Actualizar el campo service_image en el documento del servicio solo si el base64 no está vacío ni es nulo
//           await serviceRef.update({ service_image: imageUrl });
//         }

//         return res.status(200).send({
//           message: "Servicio actualizado exitosamente",
//           service: { id, ...serviceData },
//         });
//       }
//     } else {
//       const newServiceRef = await db.collection("Servicios").add(serviceData);
//       console.log("Servicio creado con ID:", newServiceRef.id);

//       if (serviceData.estatus) {
//         if (!publicOrigin) {
//           const userId = uid_taller;
//           const userRef = db.collection("Usuarios").doc(userId);
//           const userDoc = await userRef.get();

//           if (userDoc.exists) {
//             const userData = userDoc.data();
//             let cantidadServicios = parseInt(userData.subscripcion_actual.cantidad_servicios, 10) || 0;
//             cantidadServicios -= 1;

//             await userRef.update({
//               "subscripcion_actual.cantidad_servicios": cantidadServicios.toString(),
//             });
//           }
//         }

//         serviceData.id = newServiceRef.id;
//         const imageUrl = await processImage(newServiceRef.id);
//         await deleteOldImage();

//         if (base64 && base64.trim() !== '') {
//           // Actualizar el campo service_image en el documento del servicio solo si el base64 no está vacío ni es nulo
//           await newServiceRef.update({ service_image: imageUrl });
//         }

//         return res.status(201).send({
//           message: "Servicio creado exitosamente",
//           service: { id: newServiceRef.id, ...serviceData },
//         });
//       } else {
//         if (publicOrigin) {
//           const userId = uid_taller;
//           const userRef = db.collection("Usuarios").doc(userId);
//           const userDoc = await userRef.get();

//           if (userDoc.exists) {
//             const userData = userDoc.data();
//             let cantidadServicios = parseInt(userData.subscripcion_actual.cantidad_servicios, 10) || 0;
//             cantidadServicios += 1;

//             await userRef.update({
//               "subscripcion_actual.cantidad_servicios": cantidadServicios.toString(),
//             });
//           }
//         }

//         serviceData.id = newServiceRef.id;
//         const imageUrl = await processImage(newServiceRef.id);
//         await deleteOldImage();

//         if (base64 && base64.trim() !== '') {
//           // Actualizar el campo service_image en el documento del servicio solo si el base64 no está vacío ni es nulo
//           await newServiceRef.update({ service_image: imageUrl });
//         }

//         return res.status(201).send({
//           message: "Servicio creado exitosamente",
//           service: { id: newServiceRef.id, ...serviceData },
//         });
//       }
//     }
//   } catch (error) {
//     console.error("Error al guardar o actualizar el servicio:", error);
//     res.status(500).send(error);
//   }
// };


/**
 * Asocia la categoría de un servicio al negocio (Usuarios/{uid}) si aún no la tiene.
 * Deduplica por uid y por nombre (sin acentos/mayúsculas). No lanza errores:
 * si algo falla solo lo registra, para no interrumpir el guardado del servicio.
 */
const ensureCategoriaAsociadaAlNegocio = async (
  uidTaller,
  uidCategoria,
  nombreCategoria
) => {
  try {
    const tallerId = String(uidTaller || "").trim();
    const catUid = String(uidCategoria || "").trim();
    const catNombre = String(nombreCategoria || "").trim();
    if (!tallerId || !catUid || !catNombre) return;

    const userRef = db.collection("Usuarios").doc(tallerId);
    const snap = await userRef.get();
    if (!snap.exists) return;

    const data = snap.data() || {};
    const existentes = Array.isArray(data.categorias) ? data.categorias : [];

    const normalizar = (s) =>
      String(s || "")
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .trim();

    const yaPorUid = existentes.some(
      (c) => String(c?.uid || "").trim() === catUid
    );
    const yaPorNombre = existentes.some(
      (c) => normalizar(c?.nombre) === normalizar(catNombre)
    );
    if (yaPorUid || yaPorNombre) return; // el negocio ya tiene esa categoría

    const categorias = [...existentes, { uid: catUid, nombre: catNombre }];
    const categoriasUids = Array.from(
      new Set(
        categorias.map((c) => String(c?.uid || "").trim()).filter(Boolean)
      )
    );

    await userRef.update({ categorias, categoriasUids });
  } catch (e) {
    console.warn("ensureCategoriaAsociadaAlNegocio:", e?.message);
  }
};

const saveOrUpdateService = async (req, res) => {
  try {
    // Obtener los datos del servicio desde el cuerpo de la solicitud
    const {
      id,
      categoria,
      descripcion,
      estatus,
      garantia,
      nombre_servicio,
      precio,
      subcategoria,
      taller,
      uid_categoria,
      uid_servicio,
      uid_subcategoria,
      uid_taller,
      puntuacion,
      publicOrigin,
      images,
      edit,
      id_intento
    } = req.body;

    // U30: crear un servicio con `id_intento` (app 1.4.16) nunca lo duplica.
    // La app crea el intento al abrir el formulario y lo reutiliza si vuelve a
    // guardar (p. ej. tras perder la respuesta). El servicio se guarda con un
    // id derivado del intento; si ya existe, se responde como creado.
    // Sin «_» en el intento: así `service_images/<id>_` (borrado de fotos al
    // editar) nunca alcanza las de otro servicio cuyo id empiece igual.
    const intentoServicio = !id && typeof id_intento === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(id_intento) ? id_intento : null;
    const refIntentoServicio = intentoServicio && uid_taller
      ? db.collection("Servicios").doc(`serv_${String(uid_taller)}_${intentoServicio}`)
      : null;
    const responderServicioRepetido = (datos) => res.status(201).send({
      message: "Servicio creado exitosamente",
      repetido: true,
      service: { ...(datos || {}), id: refIntentoServicio.id },
    });
    if (refIntentoServicio) {
      const previo = await refIntentoServicio.get();
      if (previo.exists) {
        const p = previo.data() || {};
        // Solo el mismo taller: el id lleva su uid, pero se confirma.
        if (String(p.uid_taller || '') === String(uid_taller)) return responderServicioRepetido(p);
      }
    }


    // SEC-04: editar un servicio que ya existe solo puede su taller (o el
    // personal). Que el uid_taller del body sea de la sesión lo exige la
    // regla owner; aquí se mira el dueño guardado. Una cuenta antigua puede
    // usar su id de ficha o su uid de Auth: valen los dos.
    if (id && !esStaff(req.sesion)) {
      const actual = await db.collection("Servicios").doc(String(id)).get();
      if (actual.exists && !esTallerDe(req.sesion, actual.data() || {})) {
        if (negar(req, res, "servicio de otro taller")) return;
      }
    }
    // El certificador solo edita servicios del negocio que indica, y ese
    // negocio ya pasó el control de alcance (pendiente de su zona). Así no
    // puede tocar el servicio de otro negocio dando el id.
    if (id && esCertificador(req.sesion)) {
      const actual = await db.collection("Servicios").doc(String(id)).get();
      if (actual.exists && String((actual.data() || {}).uid_taller || "") !== String(uid_taller || "")) {
        return res.status(403).send({ message: "Ese servicio es de otro negocio.", codigo: "SIN_PERMISO" });
      }
    }

    const serviceData = {
      categoria,
      descripcion,
      estatus,
      garantia,
      nombre_servicio,
      precio,
      subcategoria,
      taller,
      uid_categoria,
      uid_servicio,
      uid_subcategoria,
      uid_taller,
      puntuacion
    };

    // Modalidad del servicio (en el local, a domicilio o ambos), nunca más
    // amplia que la del negocio. También como typeService, que es lo que lee
    // el panel.
    try {
      const negocio = require("./perfilNegocio");
      const [snapTaller, snapPrevio] = await Promise.all([
        uid_taller ? db.collection("Usuarios").doc(String(uid_taller)).get() : null,
        id ? db.collection("Servicios").doc(String(id)).get() : null,
      ]);
      const ficha = snapTaller && snapTaller.exists ? snapTaller.data() || {} : {};
      const previo = snapPrevio && snapPrevio.exists ? snapPrevio.data() || {} : null;
      const pedida = req.body.modalidad;
      if (pedida != null && !negocio.MODALIDADES.includes(pedida)) {
        return res.status(400).send({ message: "Indica si el servicio es en tu local, a domicilio o ambos." });
      }
      const modalidad = negocio.modalidadParaGuardar(pedida, ficha, previo);
      // Sin pedirla y sin cambio de modalidad del negocio, un servicio viejo
      // queda como estaba (no se le escribe nada).
      if (pedida != null || !previo || negocio.modalidadDeServicio(previo) !== modalidad) {
        serviceData.modalidad = modalidad;
        serviceData.typeService = modalidad;
      }
    } catch (e) {
      console.error("saveOrUpdateService modalidad:", e && e.message);
    }

    // Req. 006: el cupo del plan se valida con datos reales. Si no queda
    // cupo, el servicio se guarda igual pero oculto, y se avisa.
    let avisoCupo = '';
    if (serviceData.estatus === true || serviceData.estatus === 'true') {
      try {
        let yaPublicado = false;
        if (id) {
          const previo = await db.collection("Servicios").doc(id).get();
          yaPublicado = previo.exists && (previo.data() || {}).estatus === true;
        }
        if (!yaPublicado) {
          const cupo = await estadoCupo(uid_taller, { excluirId: id || undefined });
          if (cupo.total != null && cupo.publicados >= cupo.total) {
            serviceData.estatus = false;
            avisoCupo = mensajeSinCupo(cupo.total);
          }
        }
      } catch (e) {
        console.error('saveOrUpdateService cupo:', e && e.message);
      }
    }

    const getLastImageIndex = (id) => {
      return new Promise((resolve, reject) => {
        const prefix = `service_images/${id}_`;
        bucket.getFiles({ prefix })
          .then(([files]) => {
            let maxIndex = 0;
            files.forEach(file => {
              const match = file.name.match(/_(\d+)\.jpg$/);
              if (match) {
                const index = parseInt(match[1], 10);
                if (index > maxIndex) {
                  maxIndex = index;
                }
              }
            });
            resolve(maxIndex);
          })
          .catch(error => {
            reject(error);
          });
      });
    };

    const uploadImages = async (id, images) => {
      const imageUrls = [];
      for (let i = 0; i < images?.length; i++) {
        const base64 = images[i];
        const index = await getLastImageIndex(id);
        const newFileName = `service_images/${id}_${index + 1}.jpg`;
        const buffer = Buffer.from(base64, 'base64');
        const file = bucket.file(newFileName);

        await file.save(buffer, {
          metadata: { contentType: 'image/jpeg' },
          public: true,
          validation: 'md5'
        });

        const imageUrl = `https://storage.googleapis.com/${bucket.name}/${newFileName}`;
        imageUrls.push(imageUrl);
      }
      return imageUrls;
    };

    const deleteOldImages = async (id) => {
      const prefix = `service_images/${id}_`;
      const [files] = await bucket.getFiles({ prefix });

      for (const file of files) {
        await file.delete();
      }
    };

    // Asociar la categoría del servicio al negocio si aún no la tiene
    await ensureCategoriaAsociadaAlNegocio(uid_taller, uid_categoria, categoria);

    // Si `id` tiene un valor, editar el documento en la colección "Servicios"
    if (id) {
      const serviceRef = db.collection("Servicios").doc(id);
      const serviceSnapshot = await serviceRef.get();

      if (!serviceSnapshot.exists) {
        return res.status(404).send({
          message: "No se encontró el servicio con el ID proporcionado para actualizar",
        });
      }

      await serviceRef.update(serviceData);
      console.log("Servicio actualizado:", id);

      if (serviceData.estatus) {
        if (!publicOrigin) {
          const userId = uid_taller;
          const userRef = db.collection("Usuarios").doc(userId);
          const userDoc = await userRef.get();

          if (userDoc.exists) {
            const userData = userDoc.data();
            let cantidadServicios = parseInt(userData.subscripcion_actual.cantidad_servicios, 10) || 0;
            cantidadServicios -= 1;

            await userRef.update({
              "subscripcion_actual.cantidad_servicios": cantidadServicios.toString(),
            });
          }
        }

        if (edit) {
          await deleteOldImages(id);
        }

        const imageUrls = await uploadImages(id, images);
        serviceData.service_image = imageUrls;

        await serviceRef.update(serviceData);



        await sincronizarCupo(uid_taller);
        return res.status(200).send({
          message: "Servicio actualizado exitosamente",
          ...(avisoCupo ? { aviso: avisoCupo } : {}),
          service: { id, ...serviceData },
        });
      } else {
        if (publicOrigin) {
          const userId = uid_taller;
          const userRef = db.collection("Usuarios").doc(userId);
          const userDoc = await userRef.get();

          if (userDoc.exists) {
            const userData = userDoc.data();
            let cantidadServicios = parseInt(userData.subscripcion_actual.cantidad_servicios, 10) || 0;
            cantidadServicios += 1;

            await userRef.update({
              "subscripcion_actual.cantidad_servicios": cantidadServicios.toString(),
            });
          }
        }

        if (edit) {
          await deleteOldImages(id);
        }

        const imageUrls = await uploadImages(id, images);
        serviceData.service_image = imageUrls;

        await serviceRef.update(serviceData);

        await sincronizarCupo(uid_taller);
        return res.status(200).send({
          message: "Servicio actualizado exitosamente",
          ...(avisoCupo ? { aviso: avisoCupo } : {}),
          service: { id, ...serviceData },
        });
      }
    } else if (refIntentoServicio) {
      // Con intento: primero las fotos (con nombres fijos, así un reintento
      // las sobrescribe en vez de sumar copias) y al final el servicio
      // completo en una sola escritura atómica. Si el servicio existe, está
      // completo; si algo falla antes, no queda nada y el reintento lo rehace.
      // El cupo se recalcula con los datos reales (sincronizarCupo), sin
      // sumar ni restar a mano, así un reintento no lo descuenta dos veces.
      const idNuevo = refIntentoServicio.id;
      // Cada envío sube sus fotos con nombres propios: un envío que llega
      // segundo o que falla nunca toca las fotos del servicio guardado.
      const envio = require('crypto').randomUUID();
      const subidas = [];
      const borrarSubidas = () => subidas.forEach((n) => bucket.file(n).delete().catch(() => {}));
      const urls = [];
      const fotos = Array.isArray(images) ? images : [];
      try {
        for (let i = 0; i < fotos.length; i++) {
          const nombre = `service_images/${idNuevo}_${envio}_${i + 1}.jpg`;
          await bucket.file(nombre).save(Buffer.from(fotos[i], 'base64'), {
            metadata: { contentType: 'image/jpeg' },
            public: true,
            validation: 'md5',
          });
          subidas.push(nombre);
          urls.push(`https://storage.googleapis.com/${bucket.name}/${nombre}`);
        }
      } catch (e) {
        borrarSubidas();
        throw e;
      }
      const completo = { ...serviceData, id: idNuevo, service_image: urls };
      try {
        await refIntentoServicio.create(completo);
      } catch (e) {
        // Se mira qué quedó guardado. Las fotos de este envío solo se borran
        // si hay certeza de que el servicio guardado no las usa (ganó otro
        // envío). Ante cualquier duda se conservan: un error ambiguo (p. ej.
        // tiempo agotado) puede haber guardado el servicio igual.
        let guardado = null;
        try {
          const snap = await refIntentoServicio.get();
          guardado = snap.exists ? snap.data() || {} : null;
        } catch (err) { /* sin certeza: no se borra nada */ }
        if (!guardado) throw e; // no se sabe si quedó: se conserva todo y se pide reintentar
        const usadas = new Set(guardado.service_image || []);
        if (urls.length && urls.every((u) => usadas.has(u))) {
          // Es este mismo envío: quedó guardado aunque se perdiera la confirmación.
          await sincronizarCupo(uid_taller);
          return res.status(201).send({
            message: "Servicio creado exitosamente",
            ...(avisoCupo ? { aviso: avisoCupo } : {}),
            service: guardado,
          });
        }
        // Otro envío del mismo intento terminó primero (o sin fotos no se
        // distinguen): se responde con lo guardado y, si no usa ninguna foto
        // de este envío, se borran las de este.
        if (!urls.some((u) => usadas.has(u))) borrarSubidas();
        return responderServicioRepetido(guardado);
      }
      await sincronizarCupo(uid_taller);
      return res.status(201).send({
        message: "Servicio creado exitosamente",
        ...(avisoCupo ? { aviso: avisoCupo } : {}),
        service: completo,
      });
    } else {
      const newServiceRef = await db.collection("Servicios").add(serviceData);
      console.log("Servicio creado con ID:", newServiceRef.id);

      if (serviceData.estatus) {
        if (!publicOrigin) {
          const userId = uid_taller;
          const userRef = db.collection("Usuarios").doc(userId);
          const userDoc = await userRef.get();

          if (userDoc.exists) {
            const userData = userDoc.data();
            let cantidadServicios = parseInt(userData.subscripcion_actual.cantidad_servicios, 10) || 0;
            cantidadServicios -= 1;

            await userRef.update({
              "subscripcion_actual.cantidad_servicios": cantidadServicios.toString(),
            });
          }
        }

        serviceData.id = newServiceRef.id;
        const imageUrls = await uploadImages(newServiceRef.id, images);
        serviceData.service_image = imageUrls;

        await newServiceRef.update(serviceData);

        await sincronizarCupo(uid_taller);
        return res.status(201).send({
          message: "Servicio creado exitosamente",
          ...(avisoCupo ? { aviso: avisoCupo } : {}),
          service: { id: newServiceRef.id, ...serviceData },
        });
      } else {
        if (publicOrigin) {
          const userId = uid_taller;
          const userRef = db.collection("Usuarios").doc(userId);
          const userDoc = await userRef.get();

          if (userDoc.exists) {
            const userData = userDoc.data();
            let cantidadServicios = parseInt(userData.subscripcion_actual.cantidad_servicios, 10) || 0;
            cantidadServicios += 1;

            await userRef.update({
              "subscripcion_actual.cantidad_servicios": cantidadServicios.toString(),
            });
          }
        }

        serviceData.id = newServiceRef.id;

        const imageUrls = await uploadImages(newServiceRef.id, images);
        serviceData.service_image = imageUrls;

        await newServiceRef.update(serviceData);

        await sincronizarCupo(uid_taller);
        return res.status(201).send({
          message: "Servicio creado exitosamente",
          ...(avisoCupo ? { aviso: avisoCupo } : {}),
          service: { id: newServiceRef.id, ...serviceData },
        });
      }
    }
  } catch (error) {
    console.error("Error al guardar o actualizar el servicio:", error);
    res.status(500).send(error);
  }
};

// Elimina un servicio de la colección. Si el servicio está activo (publicado),
// primero libera un cupo de publicación (cantidad_servicios += 1), exactamente
// igual que al despublicarlo en el edit, para no descuadrar el contador del plan.
const deleteService = async (req, res) => {
  try {
    const { id, uid_taller } = req.body;
    if (!id) {
      return res
        .status(400)
        .send({ message: "El id del servicio es obligatorio." });
    }

    const serviceRef = db.collection("Servicios").doc(id);
    const snap = await serviceRef.get();
    if (!snap.exists) {
      return res
        .status(404)
        .send({ message: "No se encontró el servicio a eliminar." });
    }

    const serviceData = snap.data();
    // SEC-04: solo su taller (o el personal) lo borra. Antes bastaba con
    // conocer el id del servicio.
    if (!esStaff(req.sesion) && !esTallerDe(req.sesion, serviceData)) {
      if (negar(req, res, "servicio de otro taller")) return;
    }
    // Igual que al editar: el certificador solo borra un servicio del negocio
    // que indica (el que pasó el control de alcance).
    if (esCertificador(req.sesion) && String(serviceData.uid_taller || "") !== String(uid_taller || "")) {
      return res.status(403).send({ message: "Ese servicio es de otro negocio.", codigo: "SIN_PERMISO" });
    }
    // El cupo se devuelve al dueño real del servicio, no al que diga el body.
    const ownerUid = serviceData.uid_taller || uid_taller;

    // Servicio activo → liberar cupo (mismo ajuste que despublicar en el edit).
    if (serviceData.estatus === true && ownerUid) {
      const userRef = db.collection("Usuarios").doc(ownerUid);
      const userDoc = await userRef.get();
      if (userDoc.exists) {
        const userData = userDoc.data();
        let cantidadServicios =
          parseInt(userData?.subscripcion_actual?.cantidad_servicios, 10) || 0;
        cantidadServicios += 1;
        await userRef.update({
          "subscripcion_actual.cantidad_servicios": cantidadServicios.toString(),
        });
      }
    }

    // Borrar imágenes del servicio en Storage (best-effort, no bloquea el borrado).
    try {
      const [files] = await bucket.getFiles({ prefix: `service_images/${id}_` });
      for (const file of files) {
        await file.delete();
      }
    } catch (imgErr) {
      console.log(
        "No se pudieron borrar todas las imágenes del servicio:",
        imgErr?.message
      );
    }

    await serviceRef.delete();

    return res
      .status(200)
      .send({ message: "Servicio eliminado exitosamente" });
  } catch (error) {
    console.error("Error al eliminar el servicio:", error);
    return res
      .status(500)
      .send({ message: "Error al eliminar el servicio", error: error.message });
  }
};

const getPlanes = async (req, res) => {
  try {
    const result = await db
      .collection("Planes")
      .where("status", "==", "Activo") // Filtrar documentos por status "Activo"
      .get();

    if (result.empty) {
      return res
        .status(404)
        .send('No se encontraron planes con el estado "Activo"');
    }

    const planes = result.docs.map((doc) => doc.data());

    res.send(planes);
  } catch (error) {
    console.error("Error al obtener planes:", error);
    res.status(500).send("Error al obtener planes");
  }
};

const getMetodosPago = async (req, res) => {
  try {
    const result = await db
      .collection("MetodosPago")
      .where("status", "==", true) // Filtrar documentos por status "Activo"
      .get();

    if (result.empty) {
      return res
        .status(404)
        .send('No se encontraron los metodos con el estado "true"');
    }

    const planes = result.docs.map((doc) => doc.data());

    res.send(planes);
  } catch (error) {
    console.error("Error al obtener metodos:", error);
    res.status(500).send("Error al obtener metodos");
  }
};

// Función para guardar la suscripción
const uploadImage = (file, buffer) => {
  return new Promise((resolve, reject) => {
    file.save(buffer, {
      metadata: { contentType: 'image/jpeg' },
      public: true,
      validation: 'md5',
    }, (err) => {
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    });
  });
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

/** Convierte un escalar de coordenada (número, string "10,5", etc.) a número finito o NaN. */
const parseCoordScalar = (v) => {
  if (v == null || v === "") return NaN;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const t = v.trim().replace(/\s/g, "").replace(",", ".");
    const n = Number(t);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
};

const getLatLngFromUbicacion = (ubicacion) => {
  if (!ubicacion || typeof ubicacion !== "object") return { lat: NaN, lng: NaN };
  if (ubicacion instanceof GeoPoint) {
    return { lat: ubicacion.latitude, lng: ubicacion.longitude };
  }
  if (
    typeof ubicacion.latitude === "number" &&
    typeof ubicacion.longitude === "number" &&
    Number.isFinite(ubicacion.latitude) &&
    Number.isFinite(ubicacion.longitude)
  ) {
    return { lat: ubicacion.latitude, lng: ubicacion.longitude };
  }
  const lat = ubicacion.lat ?? ubicacion.latitude;
  const lng = ubicacion.lng ?? ubicacion.longitude;
  return {
    lat: parseCoordScalar(lat),
    lng: parseCoordScalar(lng),
  };
};

/** Coordenadas del taller: `ubicacion` / `location` GeoPoint o { lat, lng }; respaldo `lat`/`lng` en raíz. */
const getLatLngTallerSimple = (t) => {
  if (!t || typeof t !== "object") return { lat: NaN, lng: NaN };
  let u = getLatLngFromUbicacion(t.ubicacion);
  if (!Number.isFinite(u.lat) || !Number.isFinite(u.lng)) {
    u = getLatLngFromUbicacion(t.location);
  }
  if (Number.isFinite(u.lat) && Number.isFinite(u.lng)) {
    return u;
  }
  return {
    lat: parseCoordScalar(t.lat),
    lng: parseCoordScalar(t.lng),
  };
};

const fetchServiciosByCategoriaId = async (categoriaId) => {
  return db
    .collection("Servicios")
    .where("uid_categoria", "==", categoriaId)
    .get();
};

/** Talleres que tienen la categoría en su campo `categoriasUids` (array flat). */
const fetchTalleresByCategoria = async (categoriaId) => {
  const snapshot = await db
    .collection("Usuarios")
    .where("typeUser", "==", "Taller")
    .where("status", "==", "Aprobado")
    .where("subscripcion_actual.status", "==", "Aprobado")
    .where("categoriasUids", "array-contains", categoriaId)
    .get();

  return snapshot.docs.map((d) => ({ uid_taller: d.id, ...d.data() }));
};

const getUniqueUidTalleres = (serviciosSnapshot) => {
  const uidTalleres = new Set();
  serviciosSnapshot.docs.forEach((doc) => {
    const data = doc.data() || {};
    const uidTaller = data.uid_taller;
    if (uidTaller && typeof uidTaller === "string" && uidTaller.trim() !== "") {
      uidTalleres.add(uidTaller.trim());
    }
  });
  return Array.from(uidTalleres);
};

const fetchUsuariosByUids = async (uids) => {
  const IN_LIMIT = 10; // Firestore 'in' limit
  const talleres = [];

  const uidsList = Array.isArray(uids) ? uids : [];
  for (let i = 0; i < uidsList.length; i += IN_LIMIT) {
    const chunk = uidsList.slice(i, i + IN_LIMIT);
    const snapshot = await db
      .collection("Usuarios")
      .where(admin.firestore.FieldPath.documentId(), "in", chunk)
      .where("typeUser", "==", "Taller")
      .where("status", "==", "Aprobado")
      .where("subscripcion_actual.status", "==", "Aprobado")
      .get();

    snapshot.docs.forEach((d) => {
      talleres.push({
        uid_taller: d.id,
        ...d.data(),
      });
    });
  }

  return talleres;
};

/** Distancia Haversine (km) entre la solicitud y cada taller; añade `kmDistance`; deja ≤ radiusKm y top `limit`. */
const filterTalleresCercanos = (talleres, userLat, userLng, radiusKm = 10, limit = 10) => {
  if (!Array.isArray(talleres)) {
    return [];
  }

  const uLat = parseCoordScalar(userLat);
  const uLng = parseCoordScalar(userLng);
  if (!Number.isFinite(uLat) || !Number.isFinite(uLng)) {
    return [];
  }

  const withKm = talleres
    .map((t) => {
      const { lat, lng } = getLatLngTallerSimple(t);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        return null;
      }
      const kmDistance = getDistanceKm(uLat, uLng, lat, lng);
      if (!Number.isFinite(kmDistance)) {
        return null;
      }
      return { ...t, kmDistance };
    })
    .filter(Boolean);

  withKm.sort((a, b) => a.kmDistance - b.kmDistance);

  return withKm
    .filter((t) => t.kmDistance <= radiusKm && t.kmDistance >= 0)
    .slice(0, limit);
};

const MAX_SOLICITUDES_ABIERTAS = 3;

const saveSolicitud = async (req, res) => {
  try {
    let {
      nombreSolicitud,
      vehiculo,
      categoriaId,
      descripcion,
      urgencia,
      fotos,
      nombre_usuario,
      uid_usuario,
      phone_usuario,
      latitude,
      longitude,
      uid_taller,

    } = req.body || {};

    // Req. 006: la app pide un solo campo (la descripción). Si no llega un
    // título, se arma con el comienzo de la descripción.
    if (!String(nombreSolicitud || "").trim()) {
      const d = String(descripcion || "").trim().replace(/\s+/g, " ");
      const primera = (d.split(/[.!?]\s/)[0] || d).trim();
      nombreSolicitud = primera.length <= 50 ? primera.replace(/[.\s]+$/, "") : `${primera.slice(0, 50).replace(/\s+\S*$/, "")}…`;
    }

    if (!nombreSolicitud || !vehiculo || !vehiculo.id || !categoriaId) {
      return res.status(400).json({
        error:
          "nombreSolicitud, vehiculo (con id) y categoriaId son requeridos.",
      });
    }


    // Modo conductor (COT-0111): un taller puede pedir servicios como
    // conductor, pero nunca a su propio taller.
    const uidSolicitante = String(uid_usuario || "").trim();
    if (uidSolicitante && uid_taller && String(uid_taller).trim() === uidSolicitante) {
      return res.status(400).json({
        error: "No puedes pedirle un servicio a tu propio taller.",
      });
    }

    // Hasta MAX_SOLICITUDES_ABIERTAS esperando presupuesto a la vez (decisión
    // del dueño, 10 dic 2026; antes la app permitía una sola desde el botón
    // central y ninguna regla desde las otras entradas). Tope suave: si no se
    // puede contar, se deja pasar.
    if (!esStaff(req.sesion) && uidSolicitante) {
      let abiertas = 0;
      try {
        const snapAbiertas = await db.collection("Solicitudes")
          .where("uid_usuario", "==", uidSolicitante)
          .where("status", "==", "En espera por aprobación")
          .get();
        abiertas = snapAbiertas.size;
      } catch (e) {
        console.warn("saveSolicitud: no se pudo contar las abiertas:", e.message);
      }
      if (abiertas >= MAX_SOLICITUDES_ABIERTAS) {
        return res.status(409).json({
          error: `Ya tienes ${MAX_SOLICITUDES_ABIERTAS} solicitudes esperando presupuesto. Cancela una o espera a que te respondan para pedir otra.`,
          limite_solicitudes: true,
        });
      }
    }

    const solicitudData = {
      nombre_solicitud: nombreSolicitud,
      status: "En espera por aprobación",
      vehiculo,
      categoriaId,
      descripcion: descripcion || "",
      urgencia: urgencia || "",
      nombre_usuario: nombre_usuario || "",
      uid_usuario: uid_usuario || "",
      phone_usuario: phone_usuario || "",
      latitude: latitude ?? "",
      longitude: longitude ?? "",
      solicitud_images: [],
      fecha_solicitud: admin.firestore.Timestamp.now(),
      uid_taller: uid_taller || "",
      // Número de referencia para el negocio y el conductor (S-000123).
      ...(await require("./numeroSolicitud").numeroParaSolicitudNueva()),
    };

    const solicitudRef = await db.collection("Solicitudes").add(solicitudData);
    const solicitudId = solicitudRef.id;

    const userLat = parseCoordScalar(latitude);
    const userLng = parseCoordScalar(longitude);

    const idTallerDirigido =
      uid_taller != null && String(uid_taller).trim() !== ""
        ? String(uid_taller).trim()
        : null;

    const RADIO_KM_NOTIFICACION = 10;
    let talleresCercanos;
    let talleresParaNotificar;
    // Para la traza del envío (ver trazaSolicitud.js).
    let enCategoria = null;
    let enRadio = null;

    if (idTallerDirigido) {
      const tallerSnap = await db.collection("Usuarios").doc(idTallerDirigido).get();
      let tallerUnico = null;
      if (tallerSnap.exists) {
        const d = tallerSnap.data() || {};
        if (d.typeUser === "Taller" && d.status === "Aprobado") {
          tallerUnico = { uid_taller: tallerSnap.id, ...d };
        }
      }
      talleresCercanos = tallerUnico ? [tallerUnico] : [];
      talleresParaNotificar = talleresCercanos;
    } else {
      const [serviciosSnapshot, talleresPorCategoria] = await Promise.all([
        fetchServiciosByCategoriaId(categoriaId),
        fetchTalleresByCategoria(categoriaId),
      ]);

      const uidTalleresUnicos = getUniqueUidTalleres(serviciosSnapshot);
      const talleresPorServicio = await fetchUsuariosByUids(uidTalleresUnicos);

      // Merge: talleres encontrados por servicio + por categoría del perfil (sin duplicados)
      const vistos = new Set();
      const talleresUnidos = [];
      for (const t of [...talleresPorServicio, ...talleresPorCategoria]) {
        const id = t.uid_taller;
        if (id && !vistos.has(id)) {
          vistos.add(id);
          talleresUnidos.push(t);
        }
      }

      const sinElSolicitante = talleresUnidos.filter(
        (t) => !uidSolicitante || String(t.uid_taller) !== uidSolicitante
      );
      enCategoria = sinElSolicitante.length;
      enRadio = filterTalleresCercanos(
        sinElSolicitante, userLat, userLng, RADIO_KM_NOTIFICACION, Infinity
      ).length;

      talleresCercanos = filterTalleresCercanos(
        talleresUnidos,
        userLat,
        userLng,
        RADIO_KM_NOTIFICACION,
        10
      );
      talleresParaNotificar = talleresCercanos.filter(
        (t) =>
          Number.isFinite(t.kmDistance) && t.kmDistance <= RADIO_KM_NOTIFICACION
      );
    }
    if (uidSolicitante) {
      talleresCercanos = talleresCercanos.filter((t) => String(t.uid_taller) !== uidSolicitante);
      talleresParaNotificar = talleresParaNotificar.filter(
        (t) => String(t.uid_taller) !== uidSolicitante
      );
    }

    const { armarTraza, guardarTraza, tieneToken } = require("./trazaSolicitud");
    const talleresConToken = talleresParaNotificar.filter(tieneToken);
    // Mismo aviso de siempre; ahora se anota qué respondió Firebase a cada uno.
    const resultadosAviso = await Promise.all(
      talleresConToken.map(async (taller) => {
        try {
          await admin.messaging().send({
            notification: {
              title: "¡Nueva oportunidad!",
              body: "Un cliente cerca de ti necesita un servicio. Revisa los detalles y envía tu propuesta ahora.",
            },
            data: { secretCode: "NuevaSolicitud" },
            token: taller.token,
          });
          return { uid: taller.uid_taller, aceptado: true };
        } catch (error) {
          console.error("Aviso de solicitud no enviado:", taller.uid_taller, error?.code || error?.message);
          return { uid: taller.uid_taller, aceptado: false, codigo: error?.code || "desconocido" };
        }
      })
    );
    // La traza es de mejor esfuerzo: si falla, la solicitud sigue adelante.
    try {
      await guardarTraza(db, solicitudId, armarTraza({
        tipo: idTallerDirigido ? "directa" : "abierta",
        conUbicacion: Number.isFinite(userLat) && Number.isFinite(userLng),
        radioKm: idTallerDirigido ? null : RADIO_KM_NOTIFICACION,
        enCategoria,
        enRadio,
        candidatos: talleresParaNotificar,
        resultados: resultadosAviso,
        fecha: admin.firestore.Timestamp.now(),
      }));
    } catch (e) {
      console.warn("[traza] no se pudo armar la traza de la solicitud", solicitudId, e?.message);
    }

    const imageUrls = [];
    if (Array.isArray(fotos) && fotos.length > 0) {
      for (let i = 0; i < fotos.length; i++) {
        const base64 = fotos[i];
        if (!base64 || typeof base64 !== "string" || !base64.trim()) {
          continue;
        }

        const path = `Solicitudes/${solicitudId}/${i + 1}.jpg`;
        const buffer = Buffer.from(base64, "base64");
        const file = bucket.file(path);

        await uploadImage(file, buffer);
        const url = `https://storage.googleapis.com/${bucket.name}/${path}`;
        imageUrls.push(url);
      }
    }

    if (imageUrls.length > 0) {
      await solicitudRef.update({ solicitud_images: imageUrls });
    }

    return res.status(201).json({
      message: "Solicitud creada correctamente.",
      id: solicitudId,
      codigo_solicitud: solicitudData.codigo_solicitud || "",
      solicitud_images: imageUrls,
      // Sin token de notificaciones ni campos privados de los talleres.
      talleres: talleresCercanos.map((t) => ({
        ...limpiarUsuarioPublico(t, req.sesion, t.uid_taller),
        uid_taller: t.uid_taller,
        kmDistance: require("./perfilNegocio").distanciaPublica(t.kmDistance, t),
      })),
    });
  } catch (error) {
    console.error("Error al guardar solicitud:", error);
    return res.status(500).json({
      error: `Error al guardar solicitud: ${error.message}`,
    });
  }
};

const getSolicitudesByUsuario = async (req, res) => {
  try {
    const { uid_usuario, solo_ultima, status } = req.body || {};

    if (!uid_usuario || typeof uid_usuario !== "string" || uid_usuario.trim() === "") {
      return res
        .status(400)
        .json({ error: "uid_usuario es requerido." });
    }

    // `status` es opcional: "Mis solicitudes" pide todas las del usuario sin
    // filtrar y antes status.trim() fallaba (500) cuando no venía.
    let consulta = db.collection("Solicitudes").where("uid_usuario", "==", uid_usuario.trim());
    if (typeof status === "string" && status.trim() !== "") {
      consulta = consulta.where("status", "==", status.trim());
    }
    const snapshot = await consulta.get();

    if (snapshot.empty) {
      return res.status(200).json(solo_ultima ? null : []);
    }

    let solicitudes = snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    // Si el flag viene en true, devolver solo la solicitud más nueva (por fecha_solicitud)
    if (solo_ultima) {
      solicitudes.sort((a, b) => {
        const fa = a.fecha_solicitud?.toMillis
          ? a.fecha_solicitud.toMillis()
          : 0;
        const fb = b.fecha_solicitud?.toMillis
          ? b.fecha_solicitud.toMillis()
          : 0;
        return fb - fa; // más reciente primero
      });

      return res.status(200).json(solicitudes[0] || null);
    }

    return res.status(200).json(solicitudes);
  } catch (error) {
    console.error("Error al obtener solicitudes por usuario:", error);
    return res
      .status(500)
      .json({ error: `Error al obtener solicitudes: ${error.message}` });
  }
};

/**
 * Solo solicitudes con el `status` pedido que no tengan ninguna fila en `Propuestas`
 * (coincidencia por `uid_solicitud` = id del documento en Solicitudes). Respuesta: array únicamente.
 */
const getSolicitudesByUsuarioAndStatus = async (req, res) => {
  try {
    const { status, uid_taller } = req.body || {};

    if (!status || typeof status !== "string" || status.trim() === "") {
      return res
        .status(400)
        .json({ error: "status es requerido." });
    }

    const snapshot = await db
      .collection("Solicitudes")
      .where("status", "==", status.trim())
      .get();

    if (snapshot.empty) {
      return res.status(200).json([]);
    }

    const solicitudIds = snapshot.docs.map((d) => String(d.id).trim());

    const idsConPropuesta = new Set();
    const IN_LIMIT = 10;
    for (let i = 0; i < solicitudIds.length; i += IN_LIMIT) {
      const chunk = solicitudIds.slice(i, i + IN_LIMIT).map((id) => String(id).trim());
      const propSnap = await db
        .collection("Propuestas")
        .where("uid_solicitud", "in", chunk)
        .get();
      propSnap.docs.forEach((doc) => {
        const raw = (doc.data() || {}).uid_solicitud;
        const uidSol = raw == null ? "" : String(raw).trim();
        if (uidSol !== "") {
          idsConPropuesta.add(uidSol);
        }
      });
    }

    let solicitudes = snapshot.docs
      .map((doc) => ({
        ...doc.data(),
        id: doc.id,
      }))
      .filter((s) => !idsConPropuesta.has(String(s.id).trim()));


    if (uid_taller !== undefined && uid_taller !== null && uid_taller !== "") {
      const uidTallerTrim = String(uid_taller).trim();
      // Un taller nunca ve (ni cotiza) lo que pidió como conductor.
      solicitudes = solicitudes.filter((s) => String(s.uid_usuario || "").trim() !== uidTallerTrim);
      solicitudes = solicitudes.filter((s) => {
        const st = s.uid_taller;
        const vacio = st == null || String(st).trim() === "";
        if (vacio) return true;
        return String(st).trim() === uidTallerTrim;
      });

      const servSnap = await db
        .collection("Servicios")
        .where("uid_taller", "==", uidTallerTrim)
        .where("estatus", "==", true)
        .get();

      const categoriasTaller = new Set();
      servSnap.docs.forEach((doc) => {
        const d = doc.data() || {};
        if (d.estatus !== true) return;
        const c = d.uid_categoria;
        if (c != null && String(c).trim() !== "") {
          categoriasTaller.add(String(c).trim());
        }
      });

      if (servSnap.empty || categoriasTaller.size === 0) {
        solicitudes = [];
      } else {
        solicitudes = solicitudes.filter((s) => {
          const catId = s.categoriaId;
          if (catId == null || String(catId).trim() === "") {
            return false;
          }
          return categoriasTaller.has(String(catId).trim());
        });
      }
    }

    // Privacidad: sin contacto ni punto exacto del conductor hasta que acepte
    // una propuesta (services/privacidadSolicitud.js). El personal ve todo.
    if (!esStaff(req.sesion)) {
      const { vistaParaTaller } = require("./privacidadSolicitud");
      solicitudes = solicitudes.map(vistaParaTaller);
    }

    return res.status(200).json(solicitudes);
  } catch (error) {
    console.error("Error al obtener solicitudes por status:", error);
    return res
      .status(500)
      .json({ error: `Error al obtener solicitudes: ${error.message}` });
  }
};

const getSolicitudByServicioUid = async (req, res) => {
  try {
    const { uid_servicio } = req.body || {};

    if (!uid_servicio || typeof uid_servicio !== "string" || uid_servicio.trim() === "") {
      return res
        .status(400)
        .json({ error: "uid_servicio es requerido." });
    }

    const docRef = db.collection("Solicitudes").doc(uid_servicio.trim());
    const docSnap = await docRef.get();

    if (!docSnap.exists) {
      return res.status(200).json(null);
    }

    const datos = docSnap.data();
    if (!esStaff(req.sesion) && !esConductorDe(req.sesion, datos) && !esTallerDe(req.sesion, datos)) {
      if (negar(req, res, "solicitud ajena")) return;
    }
    let solicitud = {
      id: docSnap.id,
      ...datos,
    };
    // Un taller (p. ej. el de una solicitud dirigida a él) ve la zona y no el
    // contacto hasta que el conductor le adjudica la solicitud.
    if (!esStaff(req.sesion) && !esConductorDe(req.sesion, datos)) {
      const priv = require("./privacidadSolicitud");
      const adjudicada = esTallerDe(req.sesion, datos) && priv.adjudicadaA(datos, datos.uid_taller);
      if (!adjudicada) {
        solicitud = priv.vistaParaTaller(solicitud);
      } else {
        solicitud.ubicacion_aproximada = false;
      }
    }
    return res.status(200).json(solicitud);
  } catch (error) {
    console.error("Error al obtener solicitud por uid_servicio:", error);
    return res
      .status(500)
      .json({ error: `Error al obtener solicitud por uid_servicio: ${error.message}` });
  }
};

const getPropuestasBySolicitud = async (req, res) => {
  try {
    const { uid_solicitud } = req.body || {};

    if (!uid_solicitud || typeof uid_solicitud !== "string" || uid_solicitud.trim() === "") {
      return res
        .status(400)
        .json({ error: "uid_solicitud es requerido." });
    }

    const propuestasSnapshot = await db
      .collection("Propuestas")
      .where("uid_solicitud", "==", uid_solicitud.trim())
      .get();

    if (propuestasSnapshot.empty) {
      return res.status(200).json([]);
    }

    let propuestas = propuestasSnapshot.docs.map((doc) => {
      const data = doc.data();
      const { id: _idDoc, ...rest } = data;
      return { id: doc.id, ...rest };
    });

    // El conductor dueño y el personal ven todas; un taller, solo las suyas.
    if (!esStaff(req.sesion)) {
      const solSnap = await db.collection("Solicitudes").doc(uid_solicitud.trim()).get();
      const sol = solSnap.exists ? solSnap.data() : null;
      if (!sol) {
        if (negar(req, res, "propuestas de una solicitud que no existe")) return;
      } else if (!esConductorDe(req.sesion, sol)) {
        const propias = propuestas.filter((p) => esTallerDe(req.sesion, p));
        if (propias.length || esTallerDe(req.sesion, sol)) {
          propuestas = propias;
        } else if (negar(req, res, "propuestas de una solicitud ajena")) {
          return;
        }
      }
    }

    return res.status(200).json(propuestas);
  } catch (error) {
    console.error("Error al obtener propuestas por solicitud:", error);
    return res
      .status(500)
      .json({ error: `Error al obtener propuestas: ${error.message}` });
  }
};

const getUsuarioTokenBySolicitudUid = async (uid_solicitud) => {
  if (!uid_solicitud || typeof uid_solicitud !== "string" || !uid_solicitud.trim()) {
    return null;
  }

  const solicitudSnap = await db.collection("Solicitudes").doc(uid_solicitud.trim()).get();
  if (!solicitudSnap.exists) return null;

  const solicitudData = solicitudSnap.data() || {};
  const uidUsuario = solicitudData.uid_usuario;
  if (!uidUsuario || typeof uidUsuario !== "string" || !uidUsuario.trim()) return null;

  const usuarioSnap = await db.collection("Usuarios").doc(uidUsuario.trim()).get();
  if (!usuarioSnap.exists) return null;

  const usuarioData = usuarioSnap.data() || {};
  const token = usuarioData.token;
  if (!token || typeof token !== "string" || !token.trim()) return null;

  return token.trim();
};

const getUsuarioTokenByUid = async (uid) => {
  if (!uid || typeof uid !== "string" || !uid.trim()) return null;

  const usuarioSnap = await db.collection("Usuarios").doc(uid.trim()).get();
  if (!usuarioSnap.exists) return null;

  const usuarioData = usuarioSnap.data() || {};
  const token = usuarioData.token;
  if (!token || typeof token !== "string" || !token.trim()) return null;

  return token.trim();
};

/** Normaliza tipo de propuesta (cotizado / inspección) sin depender de tildes ni mayúsculas. */
const normalizarTipoPropuestaStatus = (statusValue) =>
  String(statusValue || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

const getNotificationPayloadForPropuestaStatus = (statusValue) => {
  const normalized = normalizarTipoPropuestaStatus(statusValue);
  if (normalized === "cotizado") {
    return {
      title: "¡Propuesta recibida! ✨",
      body: "Un taller ha respondido a tu solicitud de servicio. Revisa los detalles en la app.",
    };
  }
  if (normalized === "inspeccion") {
    return {
      title: "¡Cita de revisión sugerida!",
      body: "Un taller desea realizar una inspección previa a tu vehículo para darte un diagnóstico exacto.",
    };
  }
  return null;
};

const notifyUsuarioByPropuestaStatus = async (uid_solicitud, statusValue, propuestaId) => {
  const notification = getNotificationPayloadForPropuestaStatus(statusValue);
  if (!notification) return;

  const token = await getUsuarioTokenBySolicitudUid(uid_solicitud);
  if (!token) return;

  const reqNotif = {
    body: {
      token,
      title: notification.title,
      body: notification.body,
      secretCode: "NuevaPropuesta",
    },
  };
  const resNotif = {
    status: () => ({
      send: () => { },
    }),
  };

  await sendNotification(reqNotif, resNotif);
};

const notifyTallerPropuestaAceptada = async (uid_taller, { esInspeccion = false } = {}) => {
  const token = await getUsuarioTokenByUid(uid_taller);
  if (!token) return;

  const title = esInspeccion ? "Inspección aceptada" : "Tu propuesta fue aceptada";
  const body = esInspeccion
    ? "El usuario aceptó la inspección de su vehículo. Coordiná la visita cuando puedas."
    : "Excelente noticia. El usuario acepto tu propuesta y pronto se pondra en contacto contigo.";

  const reqNotif = {
    body: {
      token,
      title,
      body,
      secretCode: esInspeccion ? "InspeccionAceptada" : "PropuestaAceptada",
    },
  };
  const resNotif = {
    status: () => ({
      send: () => { },
    }),
  };

  await sendNotification(reqNotif, resNotif);
};

const savePropuesta = async (req, res) => {
  try {
    // La app copia en el presupuesto la solicitud que vio: no se guarda el
    // contacto del conductor ni su punto exacto (privacidadSolicitud.js).
    const body = require("./privacidadSolicitud").limpiarCuerpoPropuesta(req.body || {});

     body.fecha_propuesta = admin.firestore.Timestamp.now();

    // Modo conductor (COT-0111): un taller no cotiza lo que pidió él mismo.
    // El presupuesto además lleva el número de la solicitud (S-000123).
    const sid = String(body.uid_solicitud || "").trim();
    if (!sid) {
      return res.status(400).json({ error: "uid_solicitud es requerido." });
    }
    let sol;
    try {
      sol = await db.collection("Solicitudes").doc(sid).get();
    } catch (e) {
      console.error("savePropuesta solicitud:", e && e.message);
      return res.status(503).json({ error: "No pudimos verificar la solicitud. Intenta de nuevo." });
    }
    if (!sol.exists) {
      return res.status(404).json({ error: "La solicitud no existe." });
    }
    const d = sol.data() || {};
    const uidTaller = String((req.sesion && req.sesion.uid) || "").trim();
    if (uidTaller && String(d.uid_usuario || "").trim() === uidTaller) {
      return res.status(400).json({ error: "No puedes cotizar tu propia solicitud." });
    }
    // El presupuesto es siempre del taller que tiene la sesión, con el nombre
    // de su ficha: antes se guardaba el `uid_taller` que llegara, y cualquiera
    // podía cotizar a nombre de otro negocio. Solo cotiza un taller aprobado.
    // El personal puede registrarlo por un taller.
    if (!esStaff(req.sesion)) {
      if ((!req.sesion || req.sesion.rol !== "Taller" || !uidTaller) && negar(req, res, "solo un taller envía presupuestos")) return;
      const dirigidaA = String(d.uid_taller || "").trim();
      if (dirigidaA && !esTallerDe(req.sesion, d) && negar(req, res, "la solicitud es para otro taller")) return;
      if (uidTaller) {
        let ficha;
        try {
          ficha = await db.collection("Usuarios").doc(uidTaller).get();
        } catch (e) {
          console.error("savePropuesta ficha del taller:", e && e.message);
          return res.status(503).json({ error: "No pudimos verificar tu negocio. Intenta de nuevo." });
        }
        const f = ficha.exists ? ficha.data() || {} : {};
        const nombreFicha = String(f.nombre || "").trim();
        if ((f.typeUser !== "Taller" || f.status !== "Aprobado") && negar(req, res, "el taller no está aprobado")) return;
        if (!nombreFicha && negar(req, res, "la ficha del taller no tiene nombre")) return;
        body.uid_taller = uidTaller;
        if (nombreFicha) body.nombre_taller = nombreFicha;
      }
    }
    // Solo los tres tipos de respuesta que manda la app.
    const tipo = String(body.status == null ? "" : body.status).trim().toLowerCase();
    if (!["cotizado", "inspeccion", "rechazada"].includes(tipo)) {
      return res.status(400).json({ error: "El tipo de respuesta no es válido." });
    }
    // La solicitud y su conductor son los del documento leído, no los del envío.
    body.uid_solicitud = sid;
    if (d.uid_usuario != null) body.uid_usuario = d.uid_usuario;
    delete body.id;
    if (d.codigo_solicitud) {
      body.codigo_solicitud = d.codigo_solicitud;
      body.numero_solicitud = d.numero_solicitud;
    }

    const docRef = await db.collection("Propuestas").add(body);
    await docRef.update({ id: docRef.id });

    // Notificar usuario de la solicitud solo para status Cotizado o Inspeccion
    await notifyUsuarioByPropuestaStatus(body.uid_solicitud, body.status, docRef.id);

    return res.status(201).json({
      message: "Propuesta creada correctamente.",
      id: docRef.id,
    });
  } catch (error) {
    console.error("Error al guardar propuesta:", error);
    return res
      .status(500)
      .json({ error: `Error al guardar propuesta: ${error.message}` });
  }
};

const updateSolicitudStatus = async (req, res) => {
  try {
    const body = req.body || {};
    const { uid_solicitud, status } = body;

    if (!uid_solicitud || typeof uid_solicitud !== "string" || uid_solicitud.trim() === "") {
      return res.status(400).json({ error: "uid_solicitud es requerido." });
    }
    if (!status || typeof status !== "string" || status.trim() === "") {
      return res.status(400).json({ error: "status es requerido." });
    }

    const solicitudRef = db.collection("Solicitudes").doc(uid_solicitud.trim());
    const solicitudSnap = await solicitudRef.get();

    if (!solicitudSnap.exists) {
      return res.status(404).json({ error: "Solicitud no encontrada." });
    }

    // Solo el conductor dueño (o el personal) cambia su solicitud, y desde la
    // app lo único que puede hacer es cancelarla (antes cualquier sesión
    // cambiaba cualquier solicitud a cualquier estado).
    if (!esStaff(req.sesion)) {
      if (status.trim() !== "Cancelado") {
        return res.status(400).json({ error: "Solo puedes cancelar tu solicitud." });
      }
      if (!esConductorDe(req.sesion, solicitudSnap.data()) && negar(req, res, "no es el conductor de la solicitud")) return;
    }

    await solicitudRef.update({ status: status.trim() });

    // Luego de actualizar la solicitud, rechazar todas las propuestas asociadas
    const propuestasSnapshot = await db
      .collection("Propuestas")
      .where("uid_solicitud", "==", uid_solicitud.trim())
      .get();

    if (!propuestasSnapshot.empty) {
      const batch = db.batch();
      propuestasSnapshot.docs.forEach((doc) => {
        batch.update(doc.ref, {
          status: "Rechazada",
          fecha_rechazada: admin.firestore.Timestamp.now(),
        });
      });
      await batch.commit();
    }
    

    return res.status(200).json({
      message: "Status de la solicitud actualizado correctamente.",
      id: uid_solicitud.trim(),
      status: status.trim(),
    });
  } catch (error) {
    console.error("Error al actualizar status de la solicitud:", error);
    return res
      .status(500)
      .json({ error: `Error al actualizar solicitud: ${error.message}` });
  }
};

const updatePropuesta = async (req, res) => {
  try {
    const body = req.body || {};
    const { uid_propuesta, status } = body;

    if (!uid_propuesta || typeof uid_propuesta !== "string" || uid_propuesta.trim() === "") {
      return res.status(400).json({ error: "uid_propuesta es requerido." });
    }
    if (!status || typeof status !== "string" || status.trim() === "") {
      return res.status(400).json({ error: "status es requerido." });
    }

    const propuestaRef = db.collection("Propuestas").doc(uid_propuesta.trim());
    const propuestaSnap = await propuestaRef.get();

    if (!propuestaSnap.exists) {
      return res.status(404).json({ error: "Propuesta no encontrada." });
    }

    const propuestaData = propuestaSnap.data();
    const statusLower = status.trim().toLowerCase();
    if (statusLower !== "aceptada" && statusLower !== "rechazada") {
      return res.status(400).json({ error: "status debe ser aceptada o rechazada." });
    }

    // Aceptar o rechazar una propuesta es decisión del conductor dueño de la
    // solicitud (o del personal).
    if (!esStaff(req.sesion)) {
      const uidSol = String(propuestaData.uid_solicitud || "").trim();
      const solSnap = uidSol ? await db.collection("Solicitudes").doc(uidSol).get() : null;
      const sol = solSnap && solSnap.exists ? solSnap.data() : null;
      if (!esConductorDe(req.sesion, sol) && negar(req, res, "no es el conductor de la solicitud")) return;
      if (statusLower === "aceptada" && sol && sol.status === "Cancelado") {
        return res.status(409).json({ error: "Esta solicitud está cancelada." });
      }
    }

    const updatePropuestaData = {
      status: statusLower === "aceptada" ? "Aceptada" : "Rechazada",
    };
    if (statusLower === "aceptada") {
      updatePropuestaData.fecha_aceptada = admin.firestore.Timestamp.now();
    } else if (statusLower === "rechazada") {
      updatePropuestaData.fecha_rechazada = admin.firestore.Timestamp.now();
    }
    await propuestaRef.update(updatePropuestaData);

    if (statusLower === "aceptada") {
      const uid_solicitud = propuestaData.uid_solicitud;
      const uid_taller = propuestaData.uid_taller;

      if (!uid_solicitud || typeof uid_solicitud !== "string" || !uid_solicitud.trim()) {
        return res.status(400).json({
          error: "La propuesta no tiene uid_solicitud; no se puede actualizar la solicitud.",
        });
      }

      const solicitudRef = db.collection("Solicitudes").doc(uid_solicitud.trim());
      const solicitudSnap = await solicitudRef.get();
      if (!solicitudSnap.exists) {
        return res.status(404).json({ error: "Solicitud no encontrada." });
      }

      const solicitudUpdate = {};

      const tipoPropuestaNorm = normalizarTipoPropuestaStatus(propuestaData.status);
      const esCotizado = tipoPropuestaNorm === "cotizado";
      const esInspeccion = tipoPropuestaNorm === "inspeccion";

      if (esCotizado) {
        solicitudUpdate.nombre_taller = propuestaData.nombre_taller ?? "";
        solicitudUpdate.uid_taller = propuestaData.uid_taller ?? "";
        solicitudUpdate.comentario = propuestaData.comentario ?? "";
        solicitudUpdate.fecha_propuesta = propuestaData.fecha_propuesta ?? "";
        solicitudUpdate.precio_estimado = propuestaData.precio_estimado ?? "";
        solicitudUpdate.tiempo_estimado = propuestaData.tiempo_estimado ?? "";
      } else if (esInspeccion) {
        solicitudUpdate.nombre_taller = propuestaData.nombre_taller ?? "";
        solicitudUpdate.uid_taller = propuestaData.uid_taller ?? "";
        solicitudUpdate.comentario = propuestaData.comentario ?? "";
        solicitudUpdate.fecha_propuesta = propuestaData.fecha_propuesta ?? "";
      }

      solicitudUpdate.status = esInspeccion ? "Inspección aceptada" : "Aceptada";
      solicitudUpdate.uid_taller = uid_taller != null ? uid_taller : "";
      // Antes se copiaba a la solicitud cualquier otro campo del body (hasta
      // su dueño o su estado). La app solo manda uid_propuesta y status.
      await solicitudRef.update(solicitudUpdate);

      await notifyTallerPropuestaAceptada(uid_taller, { esInspeccion });
    }

    return res.status(200).json({
      message: "Propuesta actualizada correctamente.",
      id: uid_propuesta.trim(),
    });
  } catch (error) {
    console.error("Error al actualizar propuesta:", error);
    return res
      .status(500)
      .json({ error: `Error al actualizar propuesta: ${error.message}` });
  }
};

const MS_TRES_DIAS = 3 * 24 * 60 * 60 * 1000;

/** Estados pendientes de respuesta del usuario (no Aceptada / Rechazada). */
const STATUS_PROPUESTA_PENDIENTE_JOB = [
  "Cotizado",
  "cotizado",
  "Inspeccion",
  "inspeccion",
  "Inspección",
  "inspección",
];

const SOLICITUD_STATUS_EN_ESPERA = "En espera por aprobación";
const SOLICITUD_STATUS_CANCELADA_JOB = "Cancelado";

/**
 * Job: (1) Propuestas Cotizado/Inspección con fecha_propuesta > 3 días → Rechazada.
 * (2) Solicitudes "En espera por aprobación" con fecha_solicitud > 3 días y sin propuestas
 *     activas en Cotizado/Inspección → Cancelada.
 */
const jobRechazarPropuestasFechaPropuestaMayor3Dias = async () => {
  try {
    const limite = admin.firestore.Timestamp.fromMillis(Date.now() - MS_TRES_DIAS);
    const tsVencido = admin.firestore.Timestamp.now();
    const BATCH = 500;

    const snap = await db
      .collection("Propuestas")
      .where("fecha_propuesta", "<", limite)
      .where("status", "in", STATUS_PROPUESTA_PENDIENTE_JOB)
      .get();

    let actualizadosPropuestas = 0;
    if (!snap.empty) {
      let batch = db.batch();
      let ops = 0;

      for (const doc of snap.docs) {
        const data = doc.data() || {};

        const fp = data.fecha_propuesta;
        if (!fp || typeof fp.toMillis !== "function") continue;

        batch.update(doc.ref, {
          status: "Rechazada",
          fecha_vencido: tsVencido,
        });
        ops += 1;
        actualizadosPropuestas += 1;
        if (ops >= BATCH) {
          await batch.commit();
          batch = db.batch();
          ops = 0;
        }
      }
      if (ops > 0) {
        await batch.commit();
      }
    }

    if (actualizadosPropuestas > 0) {
      console.log(
        `jobRechazarPropuestasFechaPropuestaMayor3Dias: ${actualizadosPropuestas} propuesta(s) → Rechazada (>3 días).`,
      );
    }

    const propActivasSnap = await db
      .collection("Propuestas")
      .where("status", "in", STATUS_PROPUESTA_PENDIENTE_JOB)
      .get();

    const solicitudesConPropuestaActiva = new Set();
    propActivasSnap.docs.forEach((doc) => {
      const u = (doc.data() || {}).uid_solicitud;
      if (u != null && String(u).trim() !== "") {
        solicitudesConPropuestaActiva.add(String(u).trim());
      }
    });

    const solicSnap = await db
      .collection("Solicitudes")
      .where("status", "==", SOLICITUD_STATUS_EN_ESPERA)
      .where("fecha_solicitud", "<", limite)
      .get();

    let actualizadosSolicitudes = 0;
    if (!solicSnap.empty) {
      let batchSol = db.batch();
      let opsSol = 0;

      for (const doc of solicSnap.docs) {
        if (solicitudesConPropuestaActiva.has(doc.id)) continue;

        batchSol.update(doc.ref, {
          status: SOLICITUD_STATUS_CANCELADA_JOB,
          fecha_vencido: tsVencido,
        });
        opsSol += 1;
        actualizadosSolicitudes += 1;
        if (opsSol >= BATCH) {
          await batchSol.commit();
          batchSol = db.batch();
          opsSol = 0;
        }
      }
      if (opsSol > 0) {
        await batchSol.commit();
      }
    }

    if (actualizadosSolicitudes > 0) {
      console.log(
        `jobRechazarPropuestasFechaPropuestaMayor3Dias: ${actualizadosSolicitudes} solicitud(es) → ${SOLICITUD_STATUS_CANCELADA_JOB} (>3 días, sin propuesta Cotizado/Inspección).`,
      );
    }
  } catch (error) {
    console.error("Error en jobRechazarPropuestasFechaPropuestaMayor3Dias:", error);
  }
};

const getPropuestasByStatus = async (req, res) => {
  try {
    const { status, uid_taller } = req.body || {};

    if (!status || typeof status !== "string" || status.trim() === "") {
      return res
        .status(400)
        .json({ error: "status es requerido." });
    }
    if (!uid_taller || typeof uid_taller !== "string" || uid_taller.trim() === "") {
      return res
        .status(400)
        .json({ error: "uid_taller es requerido." });
    }

    const snapshot = await db
      .collection("Propuestas")
      .where("status", "==", status.trim())
      .where("uid_taller", "==", uid_taller.trim())
      .get();

    if (snapshot.empty) {
      return res.status(200).json([]);
    }

    const priv = require("./privacidadSolicitud");
    let propuestas = snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));
    if (!esStaff(req.sesion)) {
      // Lo que no está aceptado se muestra como en la lista abierta; lo
      // aceptado, con la ubicación exacta y el nombre de su solicitud.
      const ids = [...new Set(propuestas.filter((p) => priv.estaAceptada(p.status) && p.uid_solicitud).map((p) => String(p.uid_solicitud)))];
      const exactas = {};
      for (let i = 0; i < ids.length; i += 10) {
        const refs = ids.slice(i, i + 10).map((id) => db.collection("Solicitudes").doc(id));
        const snaps = await db.getAll(...refs);
        snaps.forEach((sn) => { if (sn.exists) exactas[sn.id] = sn.data() || {}; });
      }
      propuestas = propuestas.map((p) => {
        const sol = priv.estaAceptada(p.status) ? exactas[String(p.uid_solicitud || '')] : null;
        // Doble candado: la propuesta aceptada Y la solicitud adjudicada a este taller.
        if (!sol || !priv.adjudicadaA(sol, p.uid_taller)) return priv.vistaParaTaller(p);
        const sinCopias = { ...p };
        priv.CAMPOS_PRIVADOS.forEach((k) => delete sinCopias[k]);
        // Adjudicada: los datos del conductor tal como están en la solicitud.
        const delConductor = {};
        ['nombre_usuario', 'latitude', 'longitude', ...priv.CAMPOS_PRIVADOS].forEach((k) => {
          if (sol[k] != null) delConductor[k] = sol[k];
        });
        return { ...sinCopias, ...delConductor, ubicacion_aproximada: false };
      });
    }

    return res.status(200).json(propuestas);
  } catch (error) {
    console.error("Error al obtener propuestas por status:", error);
    return res
      .status(500)
      .json({ error: `Error al obtener propuestas: ${error.message}` });
  }
};

const ReportarPagoData = async (req, res) => {
  const {
    uid,
    emailZelle,
    cod_ref,
    bancoTranfe,
    identificacion,
    telefono,
    amount,
    paymentMethod,
    nombre,
    vigencia,
    cant_services,
    date,
    montoPago,
    SelectedBanco,
    SelectedBancoDestino,
    nombre_taller,
    base64,
    id_intento
  } = req.body;

  try {
    const userId = uid;
    const timestamp = new Date().toISOString(); // Generar la fecha y hora actuales

    // Reporte repetido del mismo intento (la app reenvía tras quedarse sin
    // respuesta): se contesta como guardado, sin crear otro ni subir de nuevo
    // el comprobante. Ver services/reportePago.js.
    const reportePago = require('./reportePago');
    const intento = reportePago.intentoDe(id_intento);
    const huella = intento ? reportePago.huellaDe(req.body) : null;
    const responderIntentoExistente = (previoData) => {
      const guardada = previoData && previoData.huella_reporte;
      if (guardada && guardada !== huella) {
        return res.status(409).send({
          message: 'Este reporte ya se había registrado con los datos que enviaste primero. Si necesitas corregir algo, escríbenos.',
          distinto: true,
        });
      }
      return res.status(201).send({ message: "Suscripción guardada con éxito.", repetido: true });
    };
    const refIntento = intento && userId
      ? db.collection('Subscripciones').doc(reportePago.idDocumento(userId, intento))
      : null;
    if (refIntento) {
      let previo;
      try {
        previo = await refIntento.get();
      } catch (e) {
        console.error('ReportarPagoData: no se pudo revisar el intento:', e && e.message);
        return res.status(503).send({ message: 'No pudimos verificar tu reporte. Intenta de nuevo en un momento.' });
      }
      if (previo.exists) {
        return responderIntentoExistente(previo.data());
      }
    }

    let imageUrl = '';
    let comprobanteSubido = '';
    if (base64 && base64.trim() !== '') {
      // Nombre único aunque lleguen dos envíos del mismo intento en el mismo
      // milisegundo: borrar el del que pierde nunca toca el del que gana.
      const newFileName = `paymentcommitment/${paymentMethod}_${userId}_${timestamp}${intento ? `_${intento}_${require('crypto').randomUUID().slice(0, 8)}` : ''}.jpg`;
      comprobanteSubido = newFileName;
      const buffer = Buffer.from(base64, 'base64');
      // Comprobante: privado, con enlace de descarga con clave.
      imageUrl = await subirArchivoPrivado(newFileName, buffer, 'image/jpeg');
    }

    const subscripcionData = {
      cantidad_servicios: cant_services == undefined ? "" : cant_services,
      comprobante_pago: {
        bancoDestino: SelectedBancoDestino == undefined ? "" : SelectedBancoDestino,
        bancoOrigen: SelectedBanco == undefined ? "" : SelectedBanco,
        cedula: identificacion == undefined ? "" : identificacion,
        correo: emailZelle == undefined ? "" : emailZelle,
        fechaPago: date == undefined ? "" : date,
        metodo: paymentMethod == undefined ? "" : paymentMethod,
        monto: montoPago == undefined ? "" : montoPago,
        // USD o VES: lo elige el negocio en efectivo; en los demás, el del método.
        moneda: reportePago.monedaDe(req.body),
        numReferencia: cod_ref == undefined ? "" : cod_ref,
        telefono: telefono == undefined ? "" : telefono,
        comprobante: imageUrl,
      },
      monto: amount == undefined ? "" : amount,
      nombre: nombre == undefined ? "" : nombre,
      status: "Por Aprobar",
      taller_uid: userId == undefined ? "" : userId,
      vigencia: vigencia == undefined ? "" : vigencia,
      fecha_inicio: admin.firestore.Timestamp.now(),
      fecha_fin: vigencia ? admin.firestore.Timestamp.fromMillis(Date.now() + parseInt(vigencia) * 24 * 60 * 60 * 1000) : "",
      nombre_taller: nombre_taller == undefined ? "" : nombre_taller,
      // Validación de pagos: fecha en que se reportó y copia de la tasa BCV y
      // de los montos (subtotal, IVA, total y Bs) de ese día.
      fecha_registro: admin.firestore.Timestamp.now(),
      ...(await require('./tasaBcv').fotoParaPago(amount)),
      ...(intento ? { id_intento: intento, huella_reporte: huella } : {}),
    };

    // Un mismo pago no se registra dos veces: si el taller ya tiene uno por
    // aprobar con la misma referencia, o uno igual enviado hace menos de dos
    // minutos (doble toque en "Enviar"), se responde bien sin crear otro.
    // Con intento no hace falta: el id del documento ya lo garantiza, y así
    // dos pagos distintos del mismo plan en poco tiempo no se confunden.
    if (!refIntento) try {
      const previos = await db.collection('Subscripciones').where('taller_uid', '==', userId).get();
      const ref = String(cod_ref == undefined ? '' : cod_ref).trim();
      const repetido = previos.docs.some((d) => {
        const p = d.data() || {};
        if (p.status !== 'Por Aprobar') return false;
        const c = p.comprobante_pago || {};
        const mismaRef = ref !== '' && String(c.numReferencia || '').trim() === ref && c.metodo === paymentMethod;
        const creado = p.fecha_registro || p.fecha_inicio;
        const ms = creado && typeof creado.toMillis === 'function' ? creado.toMillis() : 0;
        const reciente = Date.now() - ms < 2 * 60 * 1000 && p.nombre === nombre && c.metodo === paymentMethod;
        return mismaRef || reciente;
      });
      if (repetido) {
        return res.status(201).send({ message: "Suscripción guardada con éxito.", repetido: true });
      }
    } catch (e) {
      console.error('ReportarPagoData: no se pudo revisar duplicados:', e && e.message);
    }

    // Guardar el pago. Todo en una transacción (con o sin intento): el pago,
    // el aviso de «pago en revisión» y, solo si el negocio NO tiene un plan
    // vigente, el plan actual «Por Aprobar» y sus servicios apagados (como
    // antes). Con un plan vigente no se toca ni el plan ni los servicios (U2):
    // el plan nuevo empieza cuando el panel lo valida. El plan se lee dentro
    // de la transacción, así una aprobación simultánea nunca queda pisada.
    const pagoRef = refIntento || db.collection('Subscripciones').doc();
    const usuarioRef = db.collection('Usuarios').doc(userId);
    let resultado;
    try {
      resultado = await db.runTransaction(async (tx) => {
        if (refIntento) {
          const previo = await tx.get(refIntento);
          if (previo.exists) return { existente: previo.data() || {} };
        }
        const usuarioSnap = await tx.get(usuarioRef);
        if (!usuarioSnap.exists) throw new Error('El negocio no existe.');
        const actual = (usuarioSnap.data() || {}).subscripcion_actual;
        const vigente = reportePago.planVigente(actual);
        const servicios = vigente
          ? null
          : await tx.get(db.collection('Servicios').where('uid_taller', '==', userId));
        tx.create(pagoRef, subscripcionData);
        const cambios = { pago_pendiente: reportePago.resumenPendiente(subscripcionData, pagoRef.id) };
        if (!vigente) cambios.subscripcion_actual = reportePago.copiaParaPlanActual(subscripcionData, pagoRef.id);
        tx.update(usuarioRef, cambios);
        if (servicios) servicios.forEach((doc) => tx.update(doc.ref, { estatus: false }));
        return { vigente };
      });
    } catch (e) {
      if (!refIntento || !reportePago.yaExiste(e)) throw e;
      resultado = { existente: null };
    }

    if (resultado.existente !== undefined) {
      // Ya hay un pago con este intento: otro envío se adelantó, o este mismo
      // se guardó y se perdió su confirmación. El comprobante que subió este
      // envío se borra solo si NO es el que quedó en el pago; si no se puede
      // leer el pago, no se borra nada.
      let ganador = resultado.existente;
      if (!ganador) {
        try { ganador = (await refIntento.get()).data(); } catch (err) { /* se responde repetido */ }
      }
      const asociado = ganador && ganador.comprobante_pago ? ganador.comprobante_pago.comprobante : null;
      if (comprobanteSubido && ganador && asociado !== imageUrl) {
        bucket.file(comprobanteSubido).delete().catch(() => {});
      }
      return responderIntentoExistente(ganador);
    }

    return res.status(201).send({
      message: "Suscripción guardada con éxito.",
      // La app 1.4.16 lo usa para decir «tu plan actual sigue activo».
      plan_vigente: resultado.vigente === true,
    });

  } catch (error) {
    console.error("Error al guardar la suscripción:", error);
    res.status(500).send("Error al guardar la suscripción");
  }
};

const AsociarPlan = async (req, res) => {
  const {
    uid,
    plan_uid
  } = req.body;

  try {
    const userId = uid;
    const timestamp = new Date().toISOString(); // Generar la fecha y hora actuales

    console.log("plan_uid", plan_uid);
    console.log("userId", userId);


    if (plan_uid == 'gratis') {
      const planRef = await db.collection("Planes").doc('IPbc9VN1kmvIwrZHzNpd').get();
      const planData = planRef.data();
      const userRef = await db.collection("Usuarios").doc(userId).get();
      const userData = userRef.data();


      const subscripcionData = {
        cantidad_servicios: planData.cantidad_servicios == undefined ? "" : planData.cantidad_servicios,
        comprobante_pago: {
          bancoDestino: "",
          bancoOrigen: "",
          cedula: "",
          correo: "",
          fechaPago: "",
          metodo: "",
          monto: "",
          numReferencia: "",
          telefono: "",
          comprobante: "",
        },
        monto: planData.monto == undefined ? "" : planData.monto,
        nombre: planData.nombre == undefined ? "" : planData.nombre,
        status: "Aprobado",
        taller_uid: userId == undefined ? "" : userId,
        vigencia: planData.vigencia == undefined ? "" : planData.vigencia,

        // Requerimiento 001 punto 6: los dias del plan gratis NO arrancan al
        // registrarse. Quedan pendientes hasta que el certificador apruebe el
        // comercio (ver activarComercioTrasAprobacion).
        fecha_inicio: null,
        fecha_fin: null,
        pendiente_inicio: true,


        nombre_taller: userData.nombre == undefined ? "" : userData.nombre,
      };

      // Guardar en la colección Subscripciones


      const subscripcionRef = await db.collection('Subscripciones').add(subscripcionData);
      const subscripcionId = subscripcionRef.id;
      console.log(subscripcionId);

      // Guardar en el campo subscripcion_actual del documento en la colección Usuarios
      await db
        .collection('Usuarios')
        .doc(userId)
        .update({
          subscripcion_actual: { ...subscripcionData, uid: subscripcionId },
        });


      return res.status(201).send({
        message: "Suscripción guardada con éxito.",
      });

    } else {
      const planRef = await db.collection("Planes").doc(plan_uid).get();
      const planData = planRef.data();
    }
  } catch (error) {
    console.error("Error al asociar el plan:", error);
    res.status(500).send("Error al asociar el plan");
  }

};


const getPlanesActivos3Days = async () => {
  try {
    const result = await db.collection("Usuarios")
      .where("subscripcion_actual.status", "==", "Aprobado")
      .get();

    if (result.empty) {
      return console.log("No se encontraron usuarios");
    }

    const usuarios = result.docs.map((doc) => ({ ...doc.data(), _id: doc.id }));

    const fechaActual = new Date();
    const fechaEn3Dias = new Date();
    fechaEn3Dias.setDate(fechaActual.getDate() + 3);

    // Filtrar usuarios cuya fecha_fin esté a 3 días de la fecha actual
    const usuariosEn3Dias = usuarios.filter(usuario => {
      const { subscripcion_actual } = usuario;
      if (!subscripcion_actual || !subscripcion_actual.fecha_fin) {
        return false;
      }

      const fechaFin = subscripcion_actual.fecha_fin.toDate();

      // Verificar si la fecha_fin está entre hoy y 3 días
      const fechaInicio = new Date(fechaActual);
      fechaInicio.setHours(0, 0, 0, 0);

      const fechaFinComparacion = new Date(fechaEn3Dias);
      fechaFinComparacion.setHours(23, 59, 59, 999);

      return fechaFin >= fechaInicio && fechaFin <= fechaFinComparacion;
    });

    if (usuariosEn3Dias.length === 0) {
      return console.log("No se encontraron usuarios con subscripción que expire en 3 días");
    }

    // Sin imprimir tokens (son datos del dispositivo). Se omiten los talleres
    // sin token: Firebase rechazaba esos mensajes con messaging/invalid-payload.
    const conToken = usuariosEn3Dias.filter(u => typeof u.token === "string" && u.token.trim() !== "");
    const resumen = { enviados: 0, sinToken: usuariosEn3Dias.length - conToken.length, yaAvisados: 0, tokenVencido: 0, otrosErrores: 0 };
    await Promise.all(conToken.map(async usuario => {

      const fechaFin = usuario.subscripcion_actual.fecha_fin.toDate();
      const hoy = new Date();
      hoy.setHours(0, 0, 0, 0);
      const finDia = new Date(fechaFin);
      finDia.setHours(0, 0, 0, 0);
      const msPorDia = 24 * 60 * 60 * 1000;
      const diasRestantes = Math.round((finDia.getTime() - hoy.getTime()) / msPorDia);

      // Un solo aviso por hito (3 días, 1 día y el día que vence) para cada
      // plan. Antes corría cada 5 horas sin recordar a quién avisó y un
      // taller recibía hasta cinco avisos al día durante tres días.
      const hito = diasRestantes <= 0 ? 0 : diasRestantes === 1 ? 1 : diasRestantes === 3 ? 3 : null;
      if (hito === null) return;
      const finMs = fechaFin.getTime();
      const previo = usuario.aviso_plan_por_vencer || {};
      const yaEnviados = previo.fecha_fin_ms === finMs && Array.isArray(previo.hitos) ? previo.hitos : [];
      if (yaEnviados.includes(hito)) {
        resumen.yaAvisados += 1;
        return;
      }

      let titlePlazo;
      let bodyPlazo;
      if (diasRestantes <= 0) {
        titlePlazo = "Tu plan vence hoy";
        bodyPlazo =
          "Renueva hoy para que tus servicios sigan visibles para los conductores.";
      } else {
        titlePlazo = "¡Mantén tu visibilidad!";
        bodyPlazo =
          diasRestantes === 1
            ? "Tu plan vence en 1 día. Renueva ahora para seguir recibiendo solicitudes de clientes."
            : `Tu plan vence en ${diasRestantes} días. Renueva ahora para seguir recibiendo solicitudes de clientes.`;
      }

      //Send Notifications
      const message = {
        notification: {
          title: titlePlazo,
          body: bodyPlazo,
        },
        data: {
          secretCode: 'plantoexpire',
        },
        token: usuario.token,
      };

      try {
        await admin.messaging().send(message);
        resumen.enviados += 1;
        await db.collection("Usuarios").doc(usuario._id).set(
          { aviso_plan_por_vencer: { fecha_fin_ms: finMs, hitos: [...yaEnviados, hito] } },
          { merge: true }
        );
      } catch (error) {
        if (error?.code === "messaging/registration-token-not-registered") {
          resumen.tokenVencido += 1;
        } else {
          resumen.otrosErrores += 1;
          console.error("Aviso de plan por vencer no enviado:", error?.code || error?.message);
        }
      }
    }));
    console.log("Avisos de plan por vencer:", JSON.stringify(resumen));


  } catch (error) {
    console.error("Error al actualizar usuarios y servicios:", error); // Muestra el error en la consola del servidor
    console.log(`Error al actualizar usuarios y servicios: ${error.message}`); // Muestra el mensaje del error
  }
};




/**
 * Vence el plan de un negocio y apaga sus servicios solo si, releído dentro de
 * una transacción, sigue siendo el mismo plan (mismo estado y misma fecha de
 * fin) y sigue fuera de vigencia. Así el job nunca pisa un plan que el panel
 * aprobó mientras corría (U2). Devuelve true si lo venció.
 */
const vencerPlanSiSigue = async (uidUsuario, estadoEsperado, fechaFinLeida) => {
  if (!uidUsuario) return false;
  const { msDe } = require('./reportePago');
  const finLeido = msDe(fechaFinLeida);
  const ref = db.collection("Usuarios").doc(uidUsuario);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const sub = snap.exists ? (snap.data() || {}).subscripcion_actual : null;
    if (!sub || sub.status !== estadoEsperado) return false;
    // Plan gratis que espera la aprobación del negocio para arrancar: no vence.
    if (sub.pendiente_inicio === true) return false;
    const inicio = msDe(sub.fecha_inicio);
    const fin = msDe(sub.fecha_fin);
    if (!Number.isFinite(inicio) || !Number.isFinite(fin) || fin !== finLeido) return false;
    const ahora = Date.now();
    if (!(ahora < inicio || ahora > fin)) return false;
    const servicios = await tx.get(db.collection("Servicios").where("uid_taller", "==", uidUsuario));
    tx.update(ref, { "subscripcion_actual.cantidad_servicios": 0, "subscripcion_actual.status": 'Vencido' });
    servicios.forEach((doc) => {
      // Solo agrega lastActive a los que estaban activos (true → false).
      tx.update(doc.ref, doc.data().estatus === true ? { estatus: false, lastActive: true } : { estatus: false });
    });
    return true;
  });
};

const getPlanesActivos = async () => {
  try {
    const result = await db.collection("Usuarios")
      .where("subscripcion_actual.status", "==", "Aprobado")
      .get();

    if (result.empty) {
      return console.log("No se encontraron usuarios");
    }

    const usuarios = result.docs.map((doc) => doc.data());

    const fechaActual = new Date();

    const usuariosFiltrados = usuarios.filter(usuario => {


      const { subscripcion_actual } = usuario;

      // Si no existen fecha_inicio y fecha_fin, no tomar en cuenta este usuario
      if (!subscripcion_actual?.fecha_inicio || !subscripcion_actual?.fecha_fin) {
        return false;
      }
      
      const fechaInicio = subscripcion_actual?.fecha_inicio?.toDate();
      const fechaFin = subscripcion_actual?.fecha_fin?.toDate();
      return fechaActual < fechaInicio || fechaActual > fechaFin;
    });

    if (usuariosFiltrados.length === 0) {
      return console.log("No se encontraron usuarios con subscripción fuera de vigencia");
    }

    // Actualizar subscripcion_actual.cantidad_servicios a 0 y estatus a false en "Servicios".
    // Se vuelve a leer cada plan dentro de una transacción (vencerPlanSiSigue):
    // si entretanto el panel aprobó otro plan, no se toca.
    for (const usuario of usuariosFiltrados) {
      await vencerPlanSiSigue(usuario.uid, 'Aprobado', usuario.subscripcion_actual.fecha_fin);
    }

    console.log("Usuarios y servicios actualizados correctamente.");
  } catch (error) {
    console.error("Error al actualizar usuarios y servicios:", error); // Muestra el error en la consola del servidor
    console.log(`Error al actualizar usuarios y servicios: ${error.message}`); // Muestra el mensaje del error
  }




}


const getPlanesVencidos = async () => {
  try {
    const result = await db.collection("Usuarios")
      .where("subscripcion_actual.status", "==", "Vencido")
      .get();

    if (result.empty) {
      return console.log("No se encontraron usuarios");
    }

    const usuarios = result.docs.map((doc) => doc.data());

    const fechaActual = new Date();

    const usuariosFiltrados = usuarios.filter(usuario => {


      const { subscripcion_actual } = usuario;

      // Si no existen fecha_inicio y fecha_fin, no tomar en cuenta este usuario
      if (!subscripcion_actual?.fecha_inicio || !subscripcion_actual?.fecha_fin) {
        return false;
      }

      
      const fechaInicio = subscripcion_actual?.fecha_inicio?.toDate();
      const fechaFin = subscripcion_actual?.fecha_fin?.toDate();
      return fechaActual < fechaInicio || fechaActual > fechaFin;
    });

    if (usuariosFiltrados.length === 0) {
      return console.log("No se encontraron usuarios con subscripción fuera de vigencia");
    }

    // Actualizar subscripcion_actual.cantidad_servicios a 0 y estatus a false en "Servicios".
    // Se vuelve a leer cada plan dentro de una transacción (vencerPlanSiSigue):
    // si entretanto el panel aprobó otro plan, no se toca.
    for (const usuario of usuariosFiltrados) {
      await vencerPlanSiSigue(usuario.uid, 'Vencido', usuario.subscripcion_actual.fecha_fin);
    }

    console.log("Usuarios y servicios actualizados correctamente.");
  } catch (error) {
    console.error("Error al actualizar usuarios y servicios:", error); // Muestra el error en la consola del servidor
    console.log(`Error al actualizar usuarios y servicios: ${error.message}`); // Muestra el mensaje del error
  }




}

/**
 * Aviso a los certificadores de que un taller se registró o actualizó sus
 * datos. Antes la app descargaba TODOS los usuarios (GetUsers) para sacar sus
 * tokens; ahora lo resuelve el servidor.
 */
const notificarCertificadores = async (req, res) => {
  try {
    let nombre = String(req.body?.nombre_taller || "").slice(0, 80);
    // Solo un taller que está esperando revisión (la app lo llama justo
    // después de enviar su perfil) o el personal. El nombre
    // del aviso sale de la ficha del taller, no de lo que se mande.
    if (!esStaff(req.sesion)) {
      if ((!req.sesion || req.sesion.rol !== "Taller") && negar(req, res, "solo un taller avisa a los certificadores")) return;
      if (req.sesion && req.sesion.uid) {
        const ficha = await db.collection("Usuarios").doc(String(req.sesion.uid)).get();
        const f = ficha.exists ? ficha.data() || {} : {};
        const nombreFicha = String(f.nombre || "").trim();
        // El aviso es «hay un negocio por certificar»: solo vale si ese
        // negocio está de verdad esperando revisión (lo que ve el
        // certificador en su lista). Un taller ya aprobado no puede mandarlo.
        const porCertificar = f.typeUser === "Taller" && ["En espera por aprobación", "En espera de documentos"].includes(f.status);
        if (!porCertificar && negar(req, res, "el taller no está esperando revisión")) return;
        if (!nombreFicha && negar(req, res, "la ficha del taller no tiene nombre")) return;
        if (nombreFicha) nombre = nombreFicha.slice(0, 80);
      }
    }
    const snap = await db.collection("Usuarios").where("typeUser", "==", "Certificador").get();
    const mensajes = snap.docs
      .map((d) => d.data()?.token)
      .filter(Boolean)
      .map((token) => ({
        token,
        notification: {
          title: "Notificación de Registro de Nuevo Taller",
          body: `¡Hola! El taller ${nombre || "nuevo"} ha sido registrado con éxito. Te invitamos a certificarlo y verificar si cumple con los requerimientos. ¡Gracias por tu colaboración!`,
        },
        data: { secretCode: "New Taller Created" },
      }));
    if (mensajes.length) await admin.messaging().sendEach(mensajes);
    return res.status(200).send({ enviados: mensajes.length });
  } catch (error) {
    console.error("[notificarCertificadores]", error.message);
    return res.status(200).send({ enviados: 0 });
  }
};

const sendNotification = async (req, res) => {
  const { title, body, secretCode, uid_destino } = req.body;
  let { token } = req.body;
  // Lo normal: se indica a quién (uid_destino) y el servidor busca su token,
  // así los tokens push no tienen que viajar a otros usuarios.
  if (uid_destino) {
    try {
      const d = await db.collection("Usuarios").doc(String(uid_destino)).get();
      token = d.exists ? d.data()?.token : null;
    } catch (e) {
      token = null;
    }
    if (!token) return res.status(200).send({ message: "El destinatario no tiene notificaciones activas." });
  }

  const message = {
    notification: {
      title: title,
      body: body,
    },
    data: {
      secretCode: secretCode,
    },
    token: token,
  };

  try {
    const response = await admin.messaging().send(message);
    console.log("Successfully sent message:", response);
    res.status(200).send({ message: "Notification sent successfully" });
  } catch (error) {
    console.error("Error sending message:", error);
    res.status(500).send({ message: "Error sending message", error: error.message });
  }
};

const updateUsuarioDocumentacionConductor = async (req, res) => {
  try {
    const body = req.body || {};
    const uid = body.uid;

    if (!uid || typeof uid !== "string" || String(uid).trim() === "") {
      return res.status(400).json({ error: "Se debe proporcionar uid." });
    }

    const uidTrim = String(uid).trim();
    const userRef = db.collection("Usuarios").doc(uidTrim);
    const userSnap = await userRef.get();
    if (!userSnap.exists) {
      return res.status(404).json({ error: "Usuario no encontrado." });
    }

    const existing = userSnap.data() || {};
    const patch = {};

    const docFields = [
      { bodyKey: "licencia_frente_base64", fileBase: "licencia_frente" },
      { bodyKey: "licencia_reverso_base64", fileBase: "licencia_reverso" },
      { bodyKey: "certificado_medico_frente_base64", fileBase: "certificado_medico_frente" },
      { bodyKey: "certificado_medico_reverso_base64", fileBase: "certificado_medico_reverso" },
    ];

    for (const { bodyKey, fileBase } of docFields) {
      if (!Object.prototype.hasOwnProperty.call(body, bodyKey)) continue;
      patch[bodyKey] = await usuarioConductorResolveDocField(
        uidTrim,
        body[bodyKey],
        bodyKey,
        fileBase,
        existing,
      );
    }

    if (Object.prototype.hasOwnProperty.call(body, "licencia_fecha_vencimiento")) {
      patch.licencia_fecha_vencimiento = vehiculoValueToTimestamp(body.licencia_fecha_vencimiento);
    }
    if (Object.prototype.hasOwnProperty.call(body, "certificado_medico_fecha_vencimiento")) {
      patch.certificado_medico_fecha_vencimiento = vehiculoValueToTimestamp(
        body.certificado_medico_fecha_vencimiento,
      );
    }

    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: "No se enviaron campos para actualizar." });
    }

    await userRef.update(patch);

    const patchResponse = { ...patch };
    for (const k of Object.keys(patchResponse)) {
      const v = patchResponse[k];
      if (v && typeof v.toDate === "function") {
        patchResponse[k] = v.toDate().toISOString();
      }
    }

    return res.status(200).json({
      message: "Documentación de conductor actualizada.",
      uid: uidTrim,
      ...patchResponse,
    });
  } catch (error) {
    console.error("Error al actualizar documentación de conductor:", error);
    return res.status(500).json({
      message: "Error al actualizar documentación de conductor",
      error: error.message,
    });
  }
};

const UpdateUsuariosAll = async (req, res) => {
  try {
    const cuerpo = req.body || {};
    const { uid } = cuerpo;
    if (!uid) {
      return res.status(400).send({ message: "El UID es obligatorio." });
    }
    if (esCuentaAjena(req.sesion, uid, esStaff)) {
      return res.status(403).send({ message: "No tienes permiso para esta acción." });
    }

    // Solo token de notificaciones y preferencias (ver camposUsuario.js).
    const updateData = soloPermitidos(cuerpo, CAMPOS_PREFERENCIAS);
    if (Array.isArray(updateData.categorias)) {
      updateData.categoriasUids = updateData.categorias
        .map((c) => (c && typeof c.uid === "string" ? c.uid.trim() : null))
        .filter(Boolean);
    }

    // Manejo de imagen de perfil: subir base64 a Storage y NO escribirlo en Firestore.
    const base64 = typeof cuerpo.base64 === "string" ? cuerpo.base64 : "";
    const imageTodelete = fotoPropiaParaBorrar(uid, cuerpo.imageTodelete);

    if (base64 && String(base64).trim() !== "") {
      // Índice incremental (mismo patrón que UpdateClient)
      const prefix = `profileImages/${uid}`;
      const [existing] = await bucket.getFiles({ prefix });
      let maxIndex = 0;
      existing.forEach((file) => {
        const match = file.name.match(/(\d+)\.jpg$/);
        if (match) {
          const index = parseInt(match[1], 10);
          if (index > maxIndex) maxIndex = index;
        }
      });

      const newFileName = `profileImages/${uid}_${maxIndex + 1}.jpg`;
      const buffer = Buffer.from(base64, "base64");
      await bucket.file(newFileName).save(buffer, {
        metadata: { contentType: "image/jpeg" },
        public: true,
        validation: "md5",
      });
      updateData.image_perfil = `https://storage.googleapis.com/${bucket.name}/${newFileName}`;

      // Borrar imagen anterior (best-effort)
      if (imageTodelete && String(imageTodelete).trim() !== "") {
        try {
          await bucket.file(`profileImages/${imageTodelete}`).delete();
        } catch (delErr) {
          if (delErr.code !== 404) {
            console.warn("No se pudo borrar imagen anterior:", delErr.message);
          }
        }
      }
    }

    if (Object.keys(updateData).length) {
      await db.collection("Usuarios").doc(uid).update(updateData);
    }

    // Responder con un mensaje de éxito
    res
      .status(200)
      .send({ message: "Usuario actualizado con éxito", uid: uid });
  } catch (error) {
    console.error("Error al actualizar el usuario:", error);

    // En caso de error, responder con el mensaje correspondiente
    res
      .status(500)
      .send({
        message: "Error al actualizar el usuario",
        error: error.message,
      });
  }
};



const deleteUserFromAuth = async (req, res) => {
  try {
    const { uid } = req.body;

    if (!uid) {
      return res.status(400).send({ message: "El UID es requerido" });
    }

    await admin.auth().deleteUser(uid);

    await db.collection("Usuarios").doc(uid).delete();

    return res.status(200).send({ message: "Usuario eliminado exitosamente de Firebase Authentication y Firestore" });
  } catch (error) {
    console.error("Error al eliminar al usuario:", error);

    if (error.code === "auth/user-not-found") {
      return res.status(404).send({ message: "Usuario no encontrado en Firebase Authentication" });
    } else if (error.code === "not-found") {
      return res.status(404).send({ message: "Documento no encontrado en Firestore" });
    } else {
      return res.status(500).send({ message: "Error al eliminar al usuario", error: error.message });
    }
  }
};

const updateScheduleDate = async (req, res) => {
  const { uid, scheduled_visit } = req.body || {};
  if (!uid || typeof uid !== "string") {
    return res.status(400).send({ message: "uid es requerido" });
  }

  await db.collection("Usuarios").doc(uid).update({ scheduled_visit: scheduled_visit });

  return res.status(200).send({ message: "Fecha de programación actualizada con éxito" });

}

const deleteVehiculo = async (req, res) => {
  try {
    const { uiduser, uidvehicle } = req.body || {};

    if (!uiduser || !uidvehicle) {
      return res.status(400).json({ error: "uiduser y uidvehicle son requeridos." });
    }

    const userId = String(uiduser).trim();
    const vehicleId = String(uidvehicle).trim();

    if (!userId || !vehicleId) {
      return res.status(400).json({ error: "uiduser y uidvehicle no pueden estar vacíos." });
    }

    const userRef = db.collection("Usuarios").doc(userId);
    const vehiculoRef = userRef.collection("Vehiculos").doc(vehicleId);

    const vehiculoDoc = await vehiculoRef.get();
    if (!vehiculoDoc.exists) {
      return res.status(404).json({ error: "Vehículo no encontrado para este usuario." });
    }

    const userSnap = await userRef.get();
    const userData = userSnap.data() || {};
    const currentNotif = Array.isArray(userData.notificacionesVehiculos)
      ? userData.notificacionesVehiculos
      : [];
    const notificacionesVehiculos = currentNotif.filter(
      (item) => !(item && typeof item === "object" && item.uidvehicle === vehicleId)
    );

    const storagePath = `vehicles/${userId}/${vehicleId}/${vehicleId}.jpg`;
    const file = bucket.file(storagePath);
    try {
      await file.delete();
    } catch (err) {
      console.warn("No se pudo eliminar la imagen del vehículo:", err.message || err);
    }

    const batch = db.batch();
    batch.delete(vehiculoRef);
    if (userSnap.exists) {
      batch.update(userRef, { notificacionesVehiculos });
    }
    await batch.commit();

    return res.status(200).json({
      message:
        "Vehículo, su imagen (si existía) y sus notificaciones asociadas fueron eliminados correctamente.",
      uiduser: userId,
      uidvehicle: vehicleId,
    });
  } catch (error) {
    console.error("Error al eliminar vehículo:", error);
    return res.status(500).json({
      error: `Error al eliminar vehículo: ${error.message}`,
    });
  }
};

const updateVehiculoKm = async (req, res) => {
  try {
    const { uid_user, uid_vehicle, km } = req.body || {};

    if (!uid_user || typeof uid_user !== "string" || uid_user.trim() === "") {
      return res.status(400).json({ error: "uid_user es requerido." });
    }
    if (!uid_vehicle || typeof uid_vehicle !== "string" || uid_vehicle.trim() === "") {
      return res.status(400).json({ error: "uid_vehicle es requerido." });
    }
    if (km === undefined || km === null || km === "") {
      return res.status(400).json({ error: "km es requerido." });
    }

    const kmNum = typeof km === "number" ? km : parseInt(String(km).trim(), 10);
    if (!Number.isFinite(kmNum) || kmNum < 0) {
      return res.status(400).json({ error: "km debe ser un número entero mayor o igual a 0." });
    }

    const userId = uid_user.trim();
    const vehicleId = uid_vehicle.trim();

    const userRef = db.collection("Usuarios").doc(userId);
    const userSnap = await userRef.get();
    if (!userSnap.exists) {
      return res.status(404).json({ error: "Usuario no encontrado." });
    }

    const vehiculoRef = userRef.collection("Vehiculos").doc(vehicleId);
    const vehiculoSnap = await vehiculoRef.get();
    if (!vehiculoSnap.exists) {
      return res.status(404).json({ error: "Vehículo no encontrado en este usuario." });
    }

    await vehiculoRef.update({ KM: kmNum });

    return res.status(200).json({
      message: "Kilometraje del vehículo actualizado.",
      uid_user: userId,
      uid_vehicle: vehicleId,
      KM: kmNum,
    });
  } catch (error) {
    console.error("Error al actualizar KM del vehículo:", error);
    return res.status(500).json({
      error: `Error al actualizar KM: ${error.message}`,
    });
  }
};


/** Deja solo ítems de notificaciones con active === true; elimina vehículos sin ninguna activa. */
const filterNotificacionesVehiculosSoloActivas = (notificacionesVehiculos) => {
  if (!Array.isArray(notificacionesVehiculos)) return [];
  return notificacionesVehiculos
    .map((veh) => {
      if (!veh || typeof veh !== "object") return null;
      const list = Array.isArray(veh.notificaciones) ? veh.notificaciones : [];
      const notificaciones = list.filter(
        (n) => n && typeof n === "object" && n.active === true,
      );
      return { ...veh, notificaciones };
    })
    .filter((veh) => veh && veh.notificaciones.length > 0);
};

const vehiculoCamposNotificacionDesdeDoc = (data) => {
  const d = data && typeof data === "object" ? data : {};
  return {
    vehiculo_marca: vehiculoCoalesceEmpty(d.vehiculo_marca),
    vehiculo_modelo: vehiculoCoalesceEmpty(d.vehiculo_modelo),
    vehiculo_placa: vehiculoCoalesceEmpty(d.vehiculo_placa),
    vehiculo_anio: vehiculoCoalesceEmpty(d.vehiculo_anio),
  };
};

const nombreUsuarioDesdeDocUsuario = (u) => {
  if (!u || typeof u !== "object") return "";
  const raw = u.nombre ?? u.Nombre ?? u.nombre_usuario;
  return vehiculoCoalesceEmpty(raw);
};

const startOfDayLocal = (d) => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
};

/** proximaRevision en DD/MM/YYYY → inicio de ese día local, o null si no es válido. */
const parseProximaRevisionDDMMYYYY = (raw) => {
  if (raw == null) return null;
  const str = String(raw).trim();
  const m = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const day = parseInt(m[1], 10);
  const month = parseInt(m[2], 10) - 1;
  const year = parseInt(m[3], 10);
  const dt = new Date(year, month, day);
  if (dt.getFullYear() !== year || dt.getMonth() !== month || dt.getDate() !== day) return null;
  return startOfDayLocal(dt);
};

const describeVehiculoParaNotificacion = (item) => {
  const marca = vehiculoCoalesceEmpty(item.vehiculo_marca);
  const modelo = vehiculoCoalesceEmpty(item.vehiculo_modelo);
  const placa = vehiculoCoalesceEmpty(item.vehiculo_placa);
  const anio = vehiculoCoalesceEmpty(item.vehiculo_anio);
  let nucleo = "tu vehículo";
  if (marca || modelo) nucleo = [marca, modelo].filter(Boolean).join(" ").trim() || nucleo;
  const partes = [];
  if (placa) partes.push(`placa ${placa}`);
  if (anio !== "" && anio != null) partes.push(`año ${anio}`);
  if (partes.length) return `${nucleo} (${partes.join(", ")})`;
  return nucleo;
};

const lineaFechaProximaRevision = (proximaRevision) => {
  const prox = vehiculoCoalesceEmpty(proximaRevision);
  return prox ? `Tenías anotada la fecha ${prox}.` : "";
};

const lineaFechaProgramadaProxima = (proximaRevision) => {
  const prox = vehiculoCoalesceEmpty(proximaRevision);
  return prox ? `La fecha que tienes programada es el ${prox}.` : "";
};

const textoDiasRestantes = (dias) =>
  dias === 1 ? "Falta 1 día" : `Faltan ${dias} días`;

/** meta: { kind: 'vencida' } | { kind: 'proxima', diasRestantes: number } (1–7) */
const mensajeMantenimientoPushPorSecretCode = (item, meta) => {
  const nombreUser = vehiculoCoalesceEmpty(item.nombre_usuario) || "amigo";
  const nombreTipo = vehiculoCoalesceEmpty(item.nombre) || "este mantenimiento";
  const veh = describeVehiculoParaNotificacion(item);
  const fechaTxtVenc = lineaFechaProximaRevision(item.proximaRevision);
  const fechaTxtProx = lineaFechaProgramadaProxima(item.proximaRevision);
  const cierreVenc =
    "Cuando puedas, agenda o revisa el servicio para seguir manejando con tranquilidad.";
  const cierreProx =
    "Te avisamos con tiempo para que puedas organizarlo sin apuros.";

  if (meta.kind === "proxima") {
    const diasTxt = textoDiasRestantes(meta.diasRestantes);
    switch (item.secretCode) {
      case "KMCorreTiempo":
        return {
          title: "Mantenimiento preventivo",
          body: `Estás cerca del vencimiento para revisar la correa de tiempo. Evita daños mayores al motor de tu ${veh}.`,
        };
      case "UltimaAlineacionRuedas":
        return {
          title: "¡Conduce con precisión! 🛞",
          body: `Es momento de revisar la alineación y el balanceo según tu cronograma. Cuida tus neumáticos y conduce seguro.`,
        };
      case "UltimoAbastecimientoCombustible":
        return {
          title: "¡Revisa tu tanque!",
          body: `Según tu programación, estás cerca del límite para repostar combustible en tu ${veh}. ¡No esperes a que baje más!`,
        };
      case "UltimoCambioBujiasFiltro":
        return {
          title: "¡Asegura el encendido!",
          body: `Toca revisión de bujías y filtros pronto. Asegura que tu ${veh} siempre arranque a la primera.`,
        };
      case "UltimoLavado":
        return {
          title: `${nombreUser}, lavado en la mira`,
          body: `Hola ${nombreUser}, ${diasTxt} para el «${nombreTipo}» (lavado) de tu ${veh}. ${fechaTxtProx} Un buen lavado mantiene bonito el auto. ${cierreProx}`,
        };
      case "UltimoMantenimientoSistemaInyeccion":
        return {
          title: "¡Potencia al máximo!",
          body: `Se acerca el mantenimiento de inyectores según tu registro. Mejora el rendimiento y el consumo de combustible.`,
        };
      case "UltimocambioAceite":
        return {
          title: "¿Hora de un servicio?",
          body: `Tu cambio de aceite está cerca del límite programado. Agéndalo con un aliado y cuida el motor de tu ${veh}.`,
        };
      default:
        return {
          title: `${nombreUser}, mantenimiento próximo`,
          body: `Hola ${nombreUser}, ${diasTxt} para «${nombreTipo}» de tu ${veh}. ${fechaTxtProx} ${cierreProx}`,
        };
    }
  }

  switch (item.secretCode) {
    case "KMCorreTiempo":
      return {
        title: "ALERTA: Correa de tiempo",
        body: `Límite de mantenimiento excedido. Es urgente realizar este servicio en tu ${veh} para proteger el motor.`,
      };
    case "UltimaAlineacionRuedas":
      return {
        title: "Alineación vencida",
        body: `Tu historial indica que ya expiró el tiempo o kilometraje para alinear. Evita el desgaste de tus cauchos.`,
      };
    case "UltimoAbastecimientoCombustible":
      return {
        title: "Alerta de Combustible",
        body: `Ya alcanzaste el intervalo programado para cargar combustible. Reporta tu carga ahora para no perder el control de tu historial.`,
      };
    case "UltimoCambioBujiasFiltro":
      return {
        title: "Mantenimiento de Bujías/Filtro",
        body: `Intervalo de servicio excedido. Reemplaza las bujías y los filtros para evitar desgaste innecesario en tu ${veh}.`,
      };
    case "UltimoLavado":
      return {
        title: `${nombreUser}, momento de un buen lavado`,
        body: `Hola ${nombreUser}, para tu ${veh} la fecha de «${nombreTipo}» (lavado) ya pasó. ${fechaTxtVenc} Un lavado ayuda a cuidar la pintura y el valor del auto. ${cierreVenc}`,
      };
    case "UltimoMantenimientoSistemaInyeccion":
      return {
        title: "Servicio de Inyección pendiente",
        body: `Ya superaste el intervalo de limpieza programado. Evita fallas y mantén tu motor a punto.`,
      };
    case "UltimocambioAceite":
      return {
        title: "Cambio de Aceite requerido",
        body: `Ya alcanzaste el límite para tu servicio de aceite. Realízalo ahora para mantener tu estatus operativo en óptimo.`,
      };
    default:
      return {
        title: `${nombreUser}, mantenimiento pendiente`,
        body: `Hola ${nombreUser}, tu ${veh} tiene vencido el mantenimiento de «${nombreTipo}». ${fechaTxtVenc} ${cierreVenc}`,
      };
  }
};

const enviarPushMantenimientoVencido = async (item, title, body) => {
  const token = item.token;
  if (!token || typeof token !== "string" || !token.trim()) {
    console.warn("Mantenimiento vencido: sin token FCM, uiduser=", item.uiduser);
    return;
  }
  const reqNotif = {
    body: {
      token: token.trim(),
      title: String(title).slice(0, 200),
      body: String(body).slice(0, 1024),
      secretCode: item.secretCode != null ? String(item.secretCode) : "",
    },
  };

  const resNotif = {
    status: () => ({
      send: () => {},
    }),
  };
  await sendNotification(reqNotif, resNotif);
};

/**
 * Por cada notificación activa: token, uiduser, uidvehicle, campos de la notificación y datos del doc Vehiculos.
 */
const expandNotificacionesVehiculosActivasConVehiculoDocs = async (usuariosConActivas) => {
  const items = [];
  const cache = new Map();

  const getCamposVehiculo = async (uiduser, uidvehicle) => {
    const key = `${uiduser}::${uidvehicle}`;
    if (cache.has(key)) return cache.get(key);
    const snap = await db
      .collection("Usuarios")
      .doc(uiduser)
      .collection("Vehiculos")
      .doc(uidvehicle)
      .get();
    const campos = snap.exists
      ? vehiculoCamposNotificacionDesdeDoc(snap.data())
      : vehiculoCamposNotificacionDesdeDoc(null);
    cache.set(key, campos);
    return campos;
  };

  for (const u of usuariosConActivas) {
    const uiduser = u.id;
    const token = vehiculoCoalesceEmpty(u.token);
    const bloques = Array.isArray(u.notificacionesVehiculos) ? u.notificacionesVehiculos : [];

    for (const veh of bloques) {
      if (!veh || typeof veh !== "object") continue;
      const uidvehicle =
        veh.uidvehicle != null && String(veh.uidvehicle).trim() !== ""
          ? String(veh.uidvehicle).trim()
          : "";
      if (!uidvehicle) continue;

      const camposVeh = await getCamposVehiculo(uiduser, uidvehicle);
      const notifs = Array.isArray(veh.notificaciones) ? veh.notificaciones : [];

      for (const notif of notifs) {
        if (!notif || typeof notif !== "object" || notif.active !== true) continue;
        items.push({
          token,
          uiduser,
          uidvehicle,
          ...notif,
          nombre_usuario: nombreUsuarioDesdeDocUsuario(u),
          ...camposVeh,
        });
      }
    }
  }

  return items;
};

const CRON_DEFAULTS_KM_BY_SECRET_CODE = {
  UltimocambioAceite:                  500,
  KMCorreTiempo:                       1000,
  UltimoMantenimientoSistemaInyeccion: 500,
  UltimaAlineacionRuedas:              300,
  UltimoAbastecimientoCombustible:     100,
  UltimoLavado:                        100,
  UltimoCambioBujiasFiltro:            500,
};

const cronGetWarningThresholdKm = (notif) => {
  const fromApi = Number(notif?.intervaloKMXVencer);
  if (Number.isFinite(fromApi) && fromApi > 0) return Math.round(fromApi);
  const sc = String(notif?.secretCode ?? '').trim();
  if (sc && CRON_DEFAULTS_KM_BY_SECRET_CODE[sc] != null) {
    return CRON_DEFAULTS_KM_BY_SECRET_CODE[sc];
  }
  return 3000;
};

const CRON_DEFAULTS_DIAS_BY_SECRET_CODE = {
  UltimocambioAceite:                  7,
  KMCorreTiempo:                       15,
  UltimoMantenimientoSistemaInyeccion: 15,
  UltimaAlineacionRuedas:              7,
  UltimoAbastecimientoCombustible:     3,
  UltimoLavado:                        3,
  UltimoCambioBujiasFiltro:            15,
};

const cronGetWarningThresholdDias = (item) => {
  const fromApi = Number(item?.intervaloTiempoXVencer);
  if (Number.isFinite(fromApi) && fromApi > 0) return Math.round(fromApi);
  const sc = String(item?.secretCode ?? '').trim();
  if (sc && CRON_DEFAULTS_DIAS_BY_SECRET_CODE[sc] != null) {
    return CRON_DEFAULTS_DIAS_BY_SECRET_CODE[sc];
  }
  return 7;
};

/** Usuarios de la colección Usuarios que tienen el campo notificacionesVehiculos definido y no nulo (Firestore: != null excluye ausencia del campo). */
const getUsuariosConNotificacionesVehiculos = async () => {
  try {
    const snapshot = await db
      .collection("Usuarios")
      .where("notificacionesVehiculos", "!=", null)
      .get();

    if (snapshot.empty) {
      console.log("Job notificacionesVehiculos: no hay usuarios con ese campo.");
      return [];
    }

    const usuarios = snapshot.docs.map((doc) => {
      const data = doc.data();
      const notificacionesVehiculos = filterNotificacionesVehiculosSoloActivas(
        data.notificacionesVehiculos,
      );
      return {
        id: doc.id,
        ...data,
        notificacionesVehiculos,
      };
    });

    const conActivas = usuarios.filter((u) => u.notificacionesVehiculos.length > 0);

    const items = await expandNotificacionesVehiculosActivasConVehiculoDocs(conActivas);

    console.log(
      `Job notificacionesVehiculos: ${usuarios.length} usuario(s) con campo; ${conActivas.length} con active === true; ${items.length} ítem(s) expandido(s) con datos de Vehiculos/.`,
    );

    const hoy = startOfDayLocal(new Date());
    let conItemsParaPushMantenimiento = 0;
    const itemParaPushMantenimiento = [];
    for (const item of items) {
      const fechaProx = parseProximaRevisionDDMMYYYY(item.proximaRevision);
      if (!fechaProx) continue;
      if (fechaProx < hoy) {
        conItemsParaPushMantenimiento += 1;
        itemParaPushMantenimiento.push({
          ...item,
          _mantenimientoPushMeta: { kind: "vencida" },
        });
        continue;
      }
      const diasRestantes = Math.round(
        (fechaProx.getTime() - hoy.getTime()) / 86400000,
      );
      const warningThresholdDias = cronGetWarningThresholdDias(item);
      if (diasRestantes >= 1 && diasRestantes <= warningThresholdDias) {
        conItemsParaPushMantenimiento += 1;
        itemParaPushMantenimiento.push({
          ...item,
          _mantenimientoPushMeta: { kind: "proxima", diasRestantes },
        });
      }
    }
    if (conItemsParaPushMantenimiento > 0) {
      for (const item of itemParaPushMantenimiento) {
        const { title, body } = mensajeMantenimientoPushPorSecretCode(
          item,
          item._mantenimientoPushMeta,
        );
        await enviarPushMantenimientoVencido(item, title, body);
      }
    }

    return items;
  } catch (error) {
    console.error("Error al obtener usuarios con notificacionesVehiculos:", error);
    return [];
  }
};

/** secretCode en data FCM para km ≥ proximoKM (mantenimiento por odómetro vencido). */
const SECRET_CODE_PROXIMO_KM_SUPERADO = "ProximoKmSuperado";
/** secretCode en data FCM: faltan más de 0 y hasta 3000 km para llegar a proximoKM (3002 ya no entra). */
const SECRET_CODE_PROXIMO_KM_ADVERTENCIA = "ProximoKmAdvertenciaHasta3000";

const cronKmParseEnteroNoNegativo = (raw) => {
  if (raw === undefined || raw === null || raw === "") return null;
  const n = typeof raw === "number" ? raw : parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
};

const cronKmEnviarPushUsuario = async (token, title, body, secretCode) => {
  if (!token || typeof token !== "string" || !token.trim()) return false;
  const reqNotif = {
    body: {
      token: token.trim(),
      title: String(title).slice(0, 200),
      body: String(body).slice(0, 1024),
      secretCode: String(secretCode),
    },
  };
  const resNotif = {
    status: () => ({
      send: () => {},
    }),
  };
  try {
    await sendNotification(reqNotif, resNotif);
    return true;
  } catch (e) {
    console.error("cronKm push:", e.message, secretCode);
    return false;
  }
};

const cronKmMensajeSuperadoProximo = (ctx) => {
  const { vehDesc } = ctx;
  return {
    title: "Sincroniza tu odómetro",
    body: `Actualiza el kilometraje de tu ${vehDesc} para que tus recordatorios de mantenimiento sigan siendo exactos.`,
  };
};

const cronKmMensajeAdvertenciaRango = (ctx) => {
  const { vehDesc } = ctx;
  return {
    title: "Sincroniza tu odómetro",
    body: `Actualiza el kilometraje de tu ${vehDesc} para que tus recordatorios de mantenimiento sigan siendo exactos.`,
  };
};

/**
 * KM del doc Vehiculos vs proximoKM en la notificación (active === true).
 * - Si KM >= proximoKM: push amistoso (superaste el km objetivo).
 * - Si faltan de 1 a 3000 km para proximoKM: push advertencia (1200 sí; 3002 no).
 */
const cronKmEvaluarNotificacionActiva = async ({
  token,
  nombreUsuario,
  uidvehicle,
  notif,
  vehData,
}) => {
  const kmVehiculo = cronKmParseEnteroNoNegativo(vehData?.KM);
  if (kmVehiculo === null) return { enviados: 0 };

  const ultimoKM = cronKmParseEnteroNoNegativo(notif.ultimoKM ?? notif.ultimokm ?? notif.ultimo_km);
  const intervalokm = cronKmParseEnteroNoNegativo(notif.intervalokm ?? notif.intervaloKm ?? notif.intervaloKM);
  if (ultimoKM === null || intervalokm === null || intervalokm <= 0) return { enviados: 0 };

  const kmDelta = intervalokm - (kmVehiculo - ultimoKM);

  const nombreTipo = vehiculoCoalesceEmpty(notif.nombre) || "este mantenimiento";
  const vehDesc = describeVehiculoParaNotificacion(vehData || {});
  let enviados = 0;

  if (kmDelta < 0) {
    const { title, body } = cronKmMensajeSuperadoProximo({
      nombre: nombreUsuario,
      vehDesc,
      nombreTipo,
      kmVehiculo,
      proximoKM: ultimoKM + intervalokm,
    });
    const ok = await cronKmEnviarPushUsuario(token, title, body, SECRET_CODE_PROXIMO_KM_SUPERADO);
    if (ok) enviados += 1;
    return { enviados };
  }

  const warningThresholdKm = cronGetWarningThresholdKm(notif);
  if (kmDelta >= 1 && kmDelta <= warningThresholdKm) {
    const { title, body } = cronKmMensajeAdvertenciaRango({
      nombre: nombreUsuario,
      vehDesc,
      nombreTipo,
      kmVehiculo,
      proximoKM: ultimoKM + intervalokm,
      kmRestantes: kmDelta,
    });
    const ok = await cronKmEnviarPushUsuario(
      token,
      title,
      body,
      SECRET_CODE_PROXIMO_KM_ADVERTENCIA,
    );
    if (ok) enviados += 1;
  }

  return { enviados };
};

const jobNotificacionesVehiculosProximoKm = async () => {
  try {
    const snapshot = await db
      .collection("Usuarios")
      .where("notificacionesVehiculos", "!=", null)
      .get();

    if (snapshot.empty) {
      return;
    }

    let totalEnviados = 0;

    for (const doc of snapshot.docs) {
      const data = doc.data();
      const bloques = filterNotificacionesVehiculosSoloActivas(data.notificacionesVehiculos);
      if (!bloques.length) continue;

      const token = vehiculoCoalesceEmpty(data.token);
      if (!token) continue;

      const nombreUsuario = nombreUsuarioDesdeDocUsuario(data) || "amigo";
      const uiduser = doc.id;
      const userRef = db.collection("Usuarios").doc(uiduser);

      for (const veh of bloques) {
        if (!veh || typeof veh !== "object") continue;
        const uidvehicle =
          veh.uidvehicle != null && String(veh.uidvehicle).trim() !== ""
            ? String(veh.uidvehicle).trim()
            : "";
        if (!uidvehicle) continue;

        const vehSnap = await userRef.collection("Vehiculos").doc(uidvehicle).get();
        if (!vehSnap.exists) continue;
        const vehData = vehSnap.data() || {};

        const notifs = Array.isArray(veh.notificaciones) ? veh.notificaciones : [];
        for (const notif of notifs) {
          if (!notif || typeof notif !== "object" || notif.active !== true) continue;
          const { enviados } = await cronKmEvaluarNotificacionActiva({
            token,
            nombreUsuario,
            uidvehicle,
            notif,
            vehData,
          });
          totalEnviados += enviados;
        }
      }
    }

    if (totalEnviados > 0) {
      console.log(`Job proximoKM (Vehiculos): ${totalEnviados} notificación(es) enviada(s).`);
    }
  } catch (error) {
    console.error("Error en job notificaciones proximoKM:", error);
  }
};

/**
 * Recordatorios de mantenimiento (fecha y kilometraje) en un solo job diario.
 * Reemplaza a getUsuariosConNotificacionesVehiculos (fecha) y a
 * jobNotificacionesVehiculosProximoKm (km), que mandaban un aviso por cada
 * mantenimiento todos los días, sin fin. Ahora: un aviso por persona al día
 * con todo junto, y cada mantenimiento avisa según decidirAvisoMantenimiento
 * (próximo una vez; vencido al detectarlo, a los 3 y 7 días y luego semanal).
 */
const jobRecordatoriosMantenimiento = async () => {
  const resumen = { personas: 0, avisos: 0, mantenimientosIncluidos: 0, sinToken: 0, fallidos: 0 };
  try {
    const snapshot = await db
      .collection("Usuarios")
      .where("notificacionesVehiculos", "!=", null)
      .get();
    if (snapshot.empty) return resumen;

    const hoy = startOfDayLocal(new Date());
    const hoyMs = hoy.getTime();

    for (const doc of snapshot.docs) {
      const data = doc.data() || {};
      const bloques = filterNotificacionesVehiculosSoloActivas(data.notificacionesVehiculos);
      if (!bloques.length) continue;

      const userRef = db.collection("Usuarios").doc(doc.id);
      const token = vehiculoCoalesceEmpty(data.token);
      const nombreUsuario = nombreUsuarioDesdeDocUsuario(data) || "";
      const previos =
        data.avisos_mantenimiento && typeof data.avisos_mantenimiento === "object"
          ? data.avisos_mantenimiento
          : {};
      const nuevos = {};
      const aEnviar = []; // { nombreTipo, estado, vehCorto, item, meta, porKm }

      for (const veh of bloques) {
        if (!veh || typeof veh !== "object") continue;
        const uidvehicle = String(veh.uidvehicle ?? "").trim();
        if (!uidvehicle) continue;
        const vehSnap = await userRef.collection("Vehiculos").doc(uidvehicle).get();
        if (!vehSnap.exists) continue;
        const vehData = vehSnap.data() || {};
        const camposVeh = vehiculoCamposNotificacionDesdeDoc(vehData);
        const vehCorto =
          [camposVeh.vehiculo_marca, camposVeh.vehiculo_modelo].filter(Boolean).join(" ").trim() || "tu carro";
        const kmVehiculo = cronKmParseEnteroNoNegativo(vehData.KM);

        const notifs = Array.isArray(veh.notificaciones) ? veh.notificaciones : [];
        for (const notif of notifs) {
          if (!notif || typeof notif !== "object" || notif.active !== true) continue;
          const item = { ...notif, ...camposVeh, nombre_usuario: nombreUsuario };

          // Por fecha
          let estadoFecha = null;
          let diasRestantes = null;
          const fechaProx = parseProximaRevisionDDMMYYYY(notif.proximaRevision);
          if (fechaProx) {
            diasRestantes = Math.round((fechaProx.getTime() - hoyMs) / 86400000);
            if (fechaProx < hoy) estadoFecha = "vencido";
            else if (diasRestantes >= 1 && diasRestantes <= cronGetWarningThresholdDias(item)) estadoFecha = "proximo";
          }
          // Por kilometraje
          let estadoKm = null;
          const ultimoKM = cronKmParseEnteroNoNegativo(notif.ultimoKM ?? notif.ultimokm ?? notif.ultimo_km);
          const intervalokm = cronKmParseEnteroNoNegativo(notif.intervalokm ?? notif.intervaloKm ?? notif.intervaloKM);
          if (kmVehiculo !== null && ultimoKM !== null && intervalokm !== null && intervalokm > 0) {
            const kmDelta = intervalokm - (kmVehiculo - ultimoKM);
            if (kmDelta < 0) estadoKm = "vencido";
            else if (kmDelta >= 1 && kmDelta <= cronGetWarningThresholdKm(notif)) estadoKm = "proximo";
          }

          const estado = estadoFecha === "vencido" || estadoKm === "vencido"
            ? "vencido"
            : estadoFecha === "proximo" || estadoKm === "proximo"
              ? "proximo"
              : null;
          const clave = `${uidvehicle}|${String(notif.secretCode || notif.nombre || notif.id || "")}`.replace(/[.~*/[\]]/g, "_");
          const ref = `${notif.proximaRevision ?? ""}|${ultimoKM ?? ""}|${intervalokm ?? ""}`;
          const decision = decidirAvisoMantenimiento(previos[clave], estado, ref, hoyMs);
          if (decision.estado) nuevos[clave] = decision.estado;
          if (!decision.enviar) continue;

          aEnviar.push({
            clave,
            nombreTipo: vehiculoCoalesceEmpty(notif.nombre) || "mantenimiento",
            estado,
            vehCorto,
            item,
            meta: estado === "vencido" ? { kind: "vencida" } : { kind: "proxima", diasRestantes },
            porFecha: estadoFecha === estado,
          });
        }
      }

      let enviado = false;
      if (aEnviar.length) {
        resumen.personas += 1;
        resumen.mantenimientosIncluidos += aEnviar.length;
        let title;
        let body;
        if (aEnviar.length === 1 && aEnviar[0].porFecha) {
          ({ title, body } = mensajeMantenimientoPushPorSecretCode(aEnviar[0].item, aEnviar[0].meta));
        } else if (aEnviar.length === 1) {
          const a = aEnviar[0];
          title = a.estado === "vencido" ? "Mantenimiento por kilometraje" : "Se acerca un mantenimiento";
          body = a.estado === "vencido"
            ? `Tu ${a.vehCorto} ya llegó al kilometraje de «${a.nombreTipo}». Agéndalo, o actualiza el kilometraje si ya lo hiciste.`
            : `Tu ${a.vehCorto} está cerca del kilometraje de «${a.nombreTipo}». Te avisamos para que lo organices con tiempo.`;
        } else {
          const vehs = [...new Set(aEnviar.map((a) => a.vehCorto))];
          const lista = (est) => aEnviar.filter((a) => a.estado === est).map((a) => a.nombreTipo);
          const vencidos = lista("vencido");
          const proximos = lista("proximo");
          title = vehs.length === 1
            ? `Tu ${vehs[0]} tiene ${aEnviar.length} mantenimientos pendientes`
            : `Tienes ${aEnviar.length} mantenimientos pendientes`;
          body = [
            vencidos.length ? `Vencidos: ${vencidos.join(", ")}.` : "",
            proximos.length ? `Próximos: ${proximos.join(", ")}.` : "",
            "Toca para verlos y agendarlos.",
          ].filter(Boolean).join(" ");
        }
        // Códigos que la app ya lleva a la pantalla de mantenimiento.
        const codigo = aEnviar.some((a) => a.estado === "vencido")
          ? SECRET_CODE_PROXIMO_KM_SUPERADO
          : SECRET_CODE_PROXIMO_KM_ADVERTENCIA;
        if (!token) {
          resumen.sinToken += 1;
        } else {
          enviado = await cronKmEnviarPushUsuario(token, title, body, codigo);
          if (enviado) resumen.avisos += 1;
          else resumen.fallidos += 1;
        }
      }

      // Si el aviso no salió, no se marca como enviado: se intenta mañana.
      const guardar = { ...nuevos };
      if (aEnviar.length && !enviado) {
        aEnviar.forEach((a) => {
          if (previos[a.clave]) guardar[a.clave] = previos[a.clave];
          else delete guardar[a.clave];
        });
      }
      if (JSON.stringify(guardar) !== JSON.stringify(previos)) {
        await userRef.update({ avisos_mantenimiento: guardar });
      }
    }
    console.log("Recordatorios de mantenimiento:", JSON.stringify(resumen));
  } catch (error) {
    console.error("Error en recordatorios de mantenimiento:", error?.message || error);
  }
  return resumen;
};

const SECRET_CODE_LICENCIA_VENC = "licencia_fecha_vencimiento";
const SECRET_CODE_CERT_MEDICO_VENC = "certificado_medico_fecha_vencimiento";

const firestoreFechaToStartOfDayLocal = (v) => {
  if (v == null) return null;
  let d;
  if (typeof v.toDate === "function") d = v.toDate();
  else if (v instanceof Date) d = new Date(v);
  else d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  return startOfDayLocal(d);
};

const formatoFechaDDMMAAAA = (fechaInicioDia) => {
  const dd = String(fechaInicioDia.getDate()).padStart(2, "0");
  const mm = String(fechaInicioDia.getMonth() + 1).padStart(2, "0");
  const yyyy = fechaInicioDia.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
};

/** Vencida (antes de hoy) o faltan 1–30 días; si no aplica, null. */
const clasificarVencimientoDocumento = (fechaVencInicioDia) => {
  const hoy = startOfDayLocal(new Date());
  if (fechaVencInicioDia < hoy) return { kind: "vencida" };
  const diasRestantes = Math.round(
    (fechaVencInicioDia.getTime() - hoy.getTime()) / 86400000,
  );
  if (diasRestantes >= 1 && diasRestantes <= 30) {
    return { kind: "proxima", diasRestantes };
  }
  return null;
};

/** Vencida o faltan 1–31 días (~un mes); para RCV y trimestres del vehículo. */
const clasificarVencimientoDocumentoProximoMes = (fechaVencInicioDia) => {
  const hoy = startOfDayLocal(new Date());
  if (fechaVencInicioDia < hoy) return { kind: "vencida" };
  const diasRestantes = Math.round(
    (fechaVencInicioDia.getTime() - hoy.getTime()) / 86400000,
  );
  if (diasRestantes >= 1 && diasRestantes <= 31) {
    return { kind: "proxima", diasRestantes };
  }
  return null;
};

const enviarPushDocumentacionConductorJob = async (token, title, body, secretCode) => {
  if (!token || typeof token !== "string" || !token.trim()) return false;
  const reqNotif = {
    body: {
      token: token.trim(),
      title: String(title).slice(0, 200),
      body: String(body).slice(0, 1024),
      secretCode: String(secretCode),
    },
  };
  const resNotif = {
    status: () => ({
      send: () => {},
    }),
  };
  try {
    await sendNotification(reqNotif, resNotif);
    return true;
  } catch (e) {
    console.error("Push documentación conductor:", e.message, secretCode);
    return false;
  }
};

/**
 * Usuarios con licencia_fecha_vencimiento y/o certificado_medico_fecha_vencimiento.
 * Notifica si venció o faltan 1–30 días. secretCode en data: licencia_fecha_vencimiento | certificado_medico_fecha_vencimiento
 */
/**
 * Regla de repetición de avisos de vencimiento (APP-UX-3).
 * Antes de vencer: solo a los 30, 7 y 1 día y el mismo día. Ya vencido: una vez por
 * semana (7, 14, 21… días después), no todos los días. Aplica a licencia, certificado
 * médico, RCV y trimestres. El job sigue corriendo a diario; esta función decide si toca avisar hoy.
 */
const DIAS_AVISO_ANTES_DE_VENCER = [30, 7, 1, 0];
const debeNotificarVencimiento = (fechaFin) => {
  if (!(fechaFin instanceof Date) || isNaN(fechaFin.getTime())) return false;
  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);
  const dias = Math.round((fechaFin.getTime() - hoy.getTime()) / 86400000);
  if (dias >= 0) return DIAS_AVISO_ANTES_DE_VENCER.includes(dias);
  return (-dias) % 7 === 0;
};

const jobNotificacionesLicenciaYCertificadoMedico = async () => {
  try {
    const [licSnap, certSnap] = await Promise.all([
      db.collection("Usuarios").where("licencia_fecha_vencimiento", "!=", null).get(),
      db.collection("Usuarios").where("certificado_medico_fecha_vencimiento", "!=", null).get(),
    ]);

    let enviados = 0;

    const procesarCampo = async (doc, campoFecha, secretCode, esLicencia) => {
      const data = doc.data();
      const fechaFin = firestoreFechaToStartOfDayLocal(data[campoFecha]);
      if (!fechaFin) return;
      const estado = clasificarVencimientoDocumento(fechaFin);
      if (!estado) return;
      if (!debeNotificarVencimiento(fechaFin)) return;

      const token = vehiculoCoalesceEmpty(data.token);
      if (!token) return;

      const nombre = nombreUsuarioDesdeDocUsuario({ ...data }) || "amigo";
      const fechaTxt = formatoFechaDDMMAAAA(fechaFin);

      let title;
      let body;
      if (esLicencia) {
        if (estado.kind === "vencida") {
          title = `${nombre}, tu licencia está vencida`;
          body = `Hola ${nombre}, tu licencia de conducir ya venció (fecha límite ${fechaTxt}). Renovála cuanto antes para seguir manejando con respaldo legal y tranquilidad.`;
        } else {
          const diasTxt =
            estado.diasRestantes === 1
              ? "Falta 1 día"
              : `Faltan ${estado.diasRestantes} días`;
          title = `${nombre}, licencia por vencer`;
          body = `Hola ${nombre}, ${diasTxt} para que venza tu licencia (${fechaTxt}). Te conviene iniciar la renovación con tiempo.`;
        }
      } else if (estado.kind === "vencida") {
        title = `${nombre}, certificado médico vencido`;
        body = `Hola ${nombre}, tu certificado médico para conducir ya venció (fecha límite ${fechaTxt}). Renuévalo para mantener tu documentación al día.`;
      } else {
        const diasTxt =
          estado.diasRestantes === 1
            ? "Falta 1 día"
            : `Faltan ${estado.diasRestantes} días`;
        title = `${nombre}, certificado médico por vencer`;
        body = `Hola ${nombre}, ${diasTxt} para el vencimiento de tu certificado médico (${fechaTxt}). Agenda tu cita médica con anticipación.`;
      }

      const ok = await enviarPushDocumentacionConductorJob(token, title, body, secretCode);
      if (ok) enviados += 1;
    };

    for (const doc of licSnap.docs) {
      await procesarCampo(doc, "licencia_fecha_vencimiento", SECRET_CODE_LICENCIA_VENC, true);
    }
    for (const doc of certSnap.docs) {
      await procesarCampo(
        doc,
        "certificado_medico_fecha_vencimiento",
        SECRET_CODE_CERT_MEDICO_VENC,
        false,
      );
    }

    if (enviados > 0) {
      console.log(`Job licencia/certificado médico: ${enviados} notificación(es) enviada(s).`);
    }
  } catch (error) {
    console.error("Error en job licencia/certificado médico:", error);
  }
};

const SECRET_CODE_RCV_VENC = "rcv_fecha_vencimiento";
const SECRET_CODE_TRIMESTRES_VENC = "trimestres_fecha_vencimiento";

/** Usuarios/{uid}/Vehiculos/{id} → uid */
const uidUsuarioDesdeRutaVehiculo = (docRef) => {
  const parts = docRef.path.split("/");
  if (parts.length >= 4 && parts[0] === "Usuarios" && parts[2] === "Vehiculos") {
    return parts[1];
  }
  return null;
};

const obtenerUsuarioLiteParaJobVehiculo = async (uid, cache) => {
  if (cache.has(uid)) return cache.get(uid);
  const snap = await db.collection("Usuarios").doc(uid).get();
  if (!snap.exists) {
    const vacio = { token: "", nombre: "amigo" };
    cache.set(uid, vacio);
    return vacio;
  }
  const d = snap.data();
  const lite = {
    token: vehiculoCoalesceEmpty(d.token),
    nombre: nombreUsuarioDesdeDocUsuario(d) || "amigo",
  };
  cache.set(uid, lite);
  return lite;
};


const jobNotificacionesRcvYTrimestresVehiculos = async () => {
  try {
    const [rcvSnap, trimSnap] = await Promise.all([
      db.collectionGroup("Vehiculos").where("rcv_fecha_vencimiento", "!=", null).get(),
      db.collectionGroup("Vehiculos").where("trimestres_fecha_vencimiento", "!=", null).get(),
    ]);

    const userCache = new Map();
    let enviados = 0;

    const procesarVehiculoCampo = async (doc, campoFecha, secretCode, esRcv) => {
      const uid = uidUsuarioDesdeRutaVehiculo(doc.ref);
      if (!uid) return;

      const data = doc.data();
      const fechaFin = firestoreFechaToStartOfDayLocal(data[campoFecha]);
      if (!fechaFin) return;

      const estado = clasificarVencimientoDocumentoProximoMes(fechaFin);
      if (!estado) return;
      if (!debeNotificarVencimiento(fechaFin)) return;

      const { token, nombre } = await obtenerUsuarioLiteParaJobVehiculo(uid, userCache);
      if (!token) return;

      const veh = describeVehiculoParaNotificacion(data);
      const fechaTxt = formatoFechaDDMMAAAA(fechaFin);

      let title;
      let body;
      if (esRcv) {
        if (estado.kind === "vencida") {
          title = "Alerta: RCV Vencido";
          body = `La póliza de tu ${veh} expiró el ${fechaTxt}. Evita inconvenientes y ponte al día pronto.`;
        } else {
          const diasTxt =
            estado.diasRestantes === 1
              ? "Falta 1 día"
              : `Faltan ${estado.diasRestantes} días`;
          title = "¡Tu RCV vence pronto!";
          body = `${diasTxt} para el vencimiento. Recuerda renovarlo con tiempo para circular tranquilo.`;
        }
      } else if (estado.kind === "vencida") {
        title = "Trimestre Vencido";
        body = `El plazo de pago expiró el ${fechaTxt}. Te recomendamos regularizarlo para evitar recargos.`;
      } else {
        title = "¡Día de Trimestres!";
        body = `El impuesto de tu ${veh} vence pronto. Recuerda realizar tu pago municipal a tiempo.`;
      }

      const ok = await enviarPushDocumentacionConductorJob(token, title, body, secretCode);
      if (ok) enviados += 1;
    };

    for (const doc of rcvSnap.docs) {
      await procesarVehiculoCampo(doc, "rcv_fecha_vencimiento", SECRET_CODE_RCV_VENC, true);
    }
    for (const doc of trimSnap.docs) {
      await procesarVehiculoCampo(
        doc,
        "trimestres_fecha_vencimiento",
        SECRET_CODE_TRIMESTRES_VENC,
        false,
      );
    }

    if (enviados > 0) {
      console.log(`Job RCV/trimestres (Vehiculos): ${enviados} notificación(es) enviada(s).`);
    }
  } catch (error) {
    console.error("Error en job RCV/trimestres vehículos:", error);
  }
};

const SECRET_CODE_ACTUALIZAR_KM_VEHICULOS = "ActualizarKmVehiculos";

/**
 * Pone showModalKm = true en todos los documentos de Usuarios y envía push a quienes tengan token.
 * Pensado para ejecutarse ~cada 7 días vía cron (p. ej. semanal).
 */
/**
 * cargarKmVehiculos
 *
 * Se ejecuta semanalmente los lunes a las 10:00 AM (cron: '0 10 * * 1').
 *
 * Envía una notificación push a los usuarios que cumplan TODAS estas condiciones:
 *   1. Su campo `status` en la colección "Usuarios" sea "Aprobado".
 *   2. Tengan al menos un documento en su subcolección "Vehiculos".
 *   3. Tengan un token FCM válido registrado.
 *
 * Además de la notificación, marca `showModalKm: true` en el documento del usuario
 * para que la app muestre el modal de actualización de kilometraje al abrir la sesión.
 *
 * Si el token devuelve `registration-token-not-registered` (app desinstalada o token
 * expirado), lo limpia automáticamente en Firestore (`token: ""`).
 */
/**
 * Resetea showModalKm y showMaintenancePopup a true en TODOS los documentos
 * de la colección Usuarios. Se ejecuta cada lunes a las 10:00 AM.
 */
const resetWeeklyPopupFlags = async () => {
  try {
    const snapshot = await db.collection("Usuarios").get();
    if (snapshot.empty) {
      console.log("resetWeeklyPopupFlags: colección Usuarios vacía.");
      return;
    }
    const BATCH = 500;
    let updated = 0;
    for (let i = 0; i < snapshot.docs.length; i += BATCH) {
      const chunk = snapshot.docs.slice(i, i + BATCH);
      const batch = db.batch();
      for (const doc of chunk) {
        batch.update(doc.ref, { showModalKm: true, showMaintenancePopup: true });
      }
      await batch.commit();
      updated += chunk.length;
    }
    console.log(`resetWeeklyPopupFlags: ${updated} documento(s) actualizados (showModalKm + showMaintenancePopup → true).`);
  } catch (error) {
    console.error("Error en resetWeeklyPopupFlags:", error);
  }
};

const cargarKmVehiculos = async () => {
  try {
    // Solo usuarios Aprobados
    const snapshot = await db
      .collection("Usuarios")
      .where("status", "==", "Aprobado")
      .get();

    if (snapshot.empty) {
      console.log("cargarKmVehiculos: no hay usuarios aprobados.");
      return;
    }

    // Filtrar en paralelo los que tienen al menos un vehículo registrado
    // (Promise.all en lugar de for-await secuencial → todos los reads simultáneos)
    const vehiculoChecks = await Promise.all(
      snapshot.docs.map(async (doc) => {
        const vehSnap = await doc.ref.collection("Vehiculos").limit(1).get();
        return vehSnap.empty ? null : doc;
      })
    );
    const aprobadosConVehiculo = vehiculoChecks.filter(Boolean);

    if (aprobadosConVehiculo.length === 0) {
      console.log("cargarKmVehiculos: ningún usuario aprobado tiene vehículos.");
      return;
    }

    const BATCH = 500;

    // 1. Marcar showModalKm=true en batches de Firestore
    for (let i = 0; i < aprobadosConVehiculo.length; i += BATCH) {
      const chunk = aprobadosConVehiculo.slice(i, i + BATCH);
      const batch = db.batch();
      for (const doc of chunk) {
        batch.update(doc.ref, { showModalKm: true });
      }
      await batch.commit();
    }

    // 2. Construir mensajes deduplicando por token
    const seenTokens = new Set();
    let sinToken = 0;
    // messages guarda { message, doc } para poder limpiar tokens inválidos después
    const pendientes = [];

    for (const doc of aprobadosConVehiculo) {
      const data = doc.data();
      const token = vehiculoCoalesceEmpty(data.token);
      if (!token) { sinToken++; continue; }
      if (seenTokens.has(token)) continue;
      seenTokens.add(token);

      const vehDesc = describeVehiculoParaNotificacion(data);
      pendientes.push({
        doc,
        message: {
          notification: {
            title: "Sincroniza tu odómetro",
            body: `Actualiza el kilometraje de tu ${vehDesc} para que tus recordatorios de mantenimiento sigan siendo exactos.`,
          },
          data: { secretCode: String(SECRET_CODE_ACTUALIZAR_KM_VEHICULOS) },
          token,
        },
      });
    }

    // 3. Enviar en lotes de 500 usando sendEach (un solo request HTTP por lote)
    let pushes = 0;
    let invalidTokens = 0;

    for (let i = 0; i < pendientes.length; i += BATCH) {
      const chunk = pendientes.slice(i, i + BATCH);
      const batchResult = await admin.messaging().sendEach(chunk.map((p) => p.message));

      for (let j = 0; j < batchResult.responses.length; j++) {
        const resp = batchResult.responses[j];
        if (resp.success) {
          pushes++;
        } else {
          const code = resp.error?.errorInfo?.code;
          if (code === "messaging/registration-token-not-registered") {
            // Token expirado/desinstalación — limpiar en Firestore
            invalidTokens++;
            await chunk[j].doc.ref.update({ token: "" });
          } else {
            console.error(`cargarKmVehiculos push [${chunk[j].doc.id}]:`, resp.error?.message);
          }
        }
      }
    }

    console.log(
      `cargarKmVehiculos: ${aprobadosConVehiculo.length} usuario(s) aprobado(s) con vehículo(s); ` +
      `${pushes} push(es) enviados; ${sinToken} sin token; ${invalidTokens} token(s) inválido(s) limpiados.`,
    );
  } catch (error) {
    console.error("Error en cargarKmVehiculos:", error);
  }
};

/**
 * Proceso de mantenimiento: lee los Servicios, agrupa las categorías por negocio
 * (uid_taller) y las asocia al documento del Usuario (Taller) sin duplicar.
 *
 * - Cada servicio aporta { uid: uid_categoria, nombre: categoria }.
 * - Se deduplica por uid de categoría.
 * - Se conservan las categorías que el negocio ya tuviera (merge sin duplicados).
 * - Se actualiza tanto `categorias` ([{uid, nombre}]) como `categoriasUids` ([uid]).
 *
 * Body opcional:
 *   { uid_taller?: string, dryRun?: boolean }
 *   - uid_taller: procesa solo ese negocio (si se omite, procesa todos).
 *   - dryRun: true → no escribe, solo devuelve lo que haría.
 */
const asociarCategoriasDesdeServicios = async (req, res) => {
  try {
    const { uid_taller: soloTaller, dryRun } = req.body || {};

    // 1) Leer servicios (todos o los de un taller específico)
    let serviciosQuery = db.collection("Servicios");
    if (soloTaller && String(soloTaller).trim() !== "") {
      serviciosQuery = serviciosQuery.where(
        "uid_taller",
        "==",
        String(soloTaller).trim()
      );
    }
    const serviciosSnap = await serviciosQuery.get();

    // 2) Agrupar categorías por negocio: uid_taller -> Map(uid_categoria -> nombre)
    const porTaller = new Map();
    serviciosSnap.forEach((doc) => {
      const s = doc.data() || {};
      const uidTaller = String(s.uid_taller || "").trim();
      const uidCategoria = String(s.uid_categoria || "").trim();
      const nombreCategoria = String(s.categoria || "").trim();
      if (!uidTaller || !uidCategoria || !nombreCategoria) return;

      if (!porTaller.has(uidTaller)) porTaller.set(uidTaller, new Map());
      // Última escritura gana para el nombre; el uid evita duplicados.
      porTaller.get(uidTaller).set(uidCategoria, nombreCategoria);
    });

    // 3) Para cada negocio, mezclar con lo existente (sin duplicar) y actualizar
    let actualizados = 0;
    let sinCambios = 0;
    const detalle = [];

    for (const [uidTaller, catMap] of porTaller.entries()) {
      const userRef = db.collection("Usuarios").doc(uidTaller);
      const userSnap = await userRef.get();
      if (!userSnap.exists) {
        detalle.push({ uid_taller: uidTaller, estado: "usuario_no_encontrado" });
        continue;
      }

      const userData = userSnap.data() || {};

      // Categorías ya guardadas en el negocio (puede venir como [{uid,nombre}])
      const existentes = Array.isArray(userData.categorias)
        ? userData.categorias
        : [];

      // Dedupe por uid: arrancar con las existentes y sumar las de servicios
      const merge = new Map();
      existentes.forEach((c) => {
        const u = String(c?.uid || "").trim();
        const n = String(c?.nombre || "").trim();
        if (u && n) merge.set(u, n);
      });
      catMap.forEach((nombre, uid) => merge.set(uid, nombre));

      // Segundo dedupe: colapsar por nombre (case/acentos-insensible) para que no
      // queden categorías repetidas aunque vengan con uid distinto en los servicios.
      const normalizar = (s) =>
        String(s || "")
          .normalize("NFD")
          .replace(/[̀-ͯ]/g, "")
          .toLowerCase()
          .trim();
      const porNombre = new Map(); // nombreNormalizado -> { uid, nombre }
      merge.forEach((nombre, uid) => {
        const clave = normalizar(nombre);
        if (!clave) return;
        if (!porNombre.has(clave)) porNombre.set(clave, { uid, nombre });
      });

      const categorias = Array.from(porNombre.values());
      const categoriasUids = categorias.map((c) => c.uid);

      // ¿Cambió algo respecto a lo existente? (compara conjuntos de uids)
      const prevUids = new Set(
        existentes
          .map((c) => String(c?.uid || "").trim())
          .filter(Boolean)
      );
      const cambio =
        categoriasUids.length !== prevUids.size ||
        categoriasUids.some((u) => !prevUids.has(u));

      detalle.push({
        uid_taller: uidTaller,
        total_categorias: categorias.length,
        categorias: categorias.map((c) => c.nombre),
        accion: cambio ? (dryRun ? "actualizaria" : "actualizado") : "sin_cambios",
      });

      if (!cambio) {
        sinCambios += 1;
        continue;
      }

      if (!dryRun) {
        await userRef.update({ categorias, categoriasUids });
      }
      actualizados += 1;
    }

    return res.status(200).send({
      message: dryRun
        ? "Simulación completada (no se escribió nada)"
        : "Categorías asociadas a los negocios con éxito",
      dryRun: !!dryRun,
      negocios_procesados: porTaller.size,
      actualizados,
      sin_cambios: sinCambios,
      detalle,
    });
  } catch (error) {
    console.error("Error en asociarCategoriasDesdeServicios:", error);
    return res.status(500).send({
      message: "Error al asociar categorías desde servicios",
      error: error.message,
    });
  }
};


module.exports = {
  notificarCertificadores,
  getUsuarios,
  getNotificaciones,
  saveUpdateNotificationUser,
  updateNotificationUser,
  getVehiculosByUsuarioUid,
  getTiposVehiculo,
  saveOrUpdateVehiculo,
  SaveClient,
  SaveClientGoogle,
  SaveTaller,
  authenticateUser,
  getUserByUid,
  SaveTallerAll,
  UpdateTallerUsuarioDocs,
  SaveTallerExtended,
  validarRifDocumento,
  restorePass,
  getTalleres,
  actualizarStatusUsuario,
  UpdateClient,
  UpdateTaller,
  getServicesByTalleruid,
  getServiceByUid,
  getActiveCategories,
  getSubcategoriesByCategoryUid,
  saveOrUpdateService,
  deleteService,
  getPlanes,
  getMetodosPago,
  ReportarPagoData,
  // Solo para las pruebas (scripts/probar-reporte-pago.js).
  __vencerPlanSiSigue: vencerPlanSiSigue,
  saveSolicitud,
  getSolicitudesByUsuario,
  getSolicitudesByUsuarioAndStatus,
  getSolicitudByServicioUid,
  getPropuestasBySolicitud,
  savePropuesta,
  updateSolicitudStatus,
  updatePropuesta,
  getPropuestasByStatus,
  getPlanesActivos,
  sendNotification,
  UpdateUsuariosAll,
  updateUsuarioDocumentacionConductor,
  deleteUserFromAuth,
  getPlanesActivos3Days,
  getUsuariosConNotificacionesVehiculos,
  jobNotificacionesLicenciaYCertificadoMedico,
  jobNotificacionesRcvYTrimestresVehiculos,
  jobNotificacionesVehiculosProximoKm,
  jobRecordatoriosMantenimiento,
  AsociarPlan,
  updateScheduleDate,
  getPlanesVencidos,
  deleteVehiculo,
  updateVehiculoKm,
  cargarKmVehiculos,
  jobRechazarPropuestasFechaPropuestaMayor3Dias,
  getServicesByTallerUidTrue,
  asociarCategoriasDesdeServicios,
  resetWeeklyPopupFlags
};
