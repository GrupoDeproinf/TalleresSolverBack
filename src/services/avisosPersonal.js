// Avisos push que el personal de Solvers manda a un taller
// (POST /usuarios/sendNotification).
//
// Antes la ruta mandaba el título y el texto que llegaran, a quien fuera:
// servía para escribirle cualquier cosa a cualquier usuario. Ahora:
//   - solo la llama el personal (lo exige la regla en middlewares/auth.js);
//   - el aviso tiene que ser uno de los conocidos (se elige por el título que
//     ya mandan el panel y la app) y el TEXTO lo pone el servidor;
//   - el destinatario tiene que ser un taller.
// El panel y la app publicados siguen funcionando sin cambios: mandan estos
// mismos títulos. Pueden indicar el taller con `uid_destino` (preferido: el
// token push no viaja) o, como hasta ahora, con su `token`.

const { admin, db } = require('../firebase');

// título que manda el cliente → lo que de verdad se envía
const PLANTILLAS = {
  'Pago validado': {
    body: 'Hola, se ha validado su pago exitosamente',
    secretCode: 'Validar codigo',
  },
  'Pago rechazado': {
    body: 'Hola, se ha rechazado su pago',
    secretCode: 'Validar codigo',
  },
  'Taller aprobado': {
    body: 'Tu taller fue aprobado. Ya puedes ingresar y continuar usando la plataforma.',
    secretCode: 'Aprobacion de taller',
  },
  'Notificación de Aprobación de Taller': {
    body: '¡Felicitaciones! Su taller ha sido aprobado con éxito.',
    secretCode: 'Aprovado Taller',
  },
  'Notificación de Rechazo de Taller': {
    body: 'Su taller no fue aprobado. Revise los requisitos e inténtelo nuevamente.',
    secretCode: 'Rechazo Taller',
  },
};

const esTaller = (d) => !!d && d.typeUser === 'Taller' && d.status !== 'Eliminado';

/** Token push del taller destinatario, o un motivo para no enviar. */
const tokenDelTaller = async ({ uid_destino, token }) => {
  if (typeof uid_destino === 'string' && uid_destino.trim()) {
    const d = await db.collection('Usuarios').doc(uid_destino.trim()).get();
    if (!d.exists || !esTaller(d.data())) return { motivo: 'destinatario' };
    const t = String(d.data().token || '').trim();
    return t ? { token: t } : { motivo: 'sin-token' };
  }
  if (typeof token === 'string' && token.trim()) {
    // Forma antigua: llega el token. Solo vale si es el de un taller.
    const s = await db.collection('Usuarios').where('token', '==', token.trim()).limit(5).get();
    return s.docs.some((x) => esTaller(x.data())) ? { token: token.trim() } : { motivo: 'destinatario' };
  }
  return { motivo: 'sin-token' };
};

const enviarAvisoDePersonal = async (req, res) => {
  const cuerpo = req.body || {};
  const titulo = typeof cuerpo.title === 'string' ? cuerpo.title.trim() : '';
  const plantilla = Object.prototype.hasOwnProperty.call(PLANTILLAS, titulo) ? PLANTILLAS[titulo] : null;
  if (!plantilla) return res.status(400).send({ message: 'Ese aviso no existe.' });

  let destino;
  try {
    destino = await tokenDelTaller(cuerpo);
  } catch (e) {
    console.error('[aviso] no se pudo leer el destinatario:', e && e.message);
    return res.status(503).send({ message: 'No pudimos enviar el aviso. Intenta de nuevo.' });
  }
  if (destino.motivo === 'destinatario') return res.status(400).send({ message: 'El destinatario no es un taller.' });
  if (destino.motivo === 'sin-token') return res.status(200).send({ message: 'El destinatario no tiene notificaciones activas.' });

  try {
    await admin.messaging().send({
      token: destino.token,
      notification: { title: titulo, body: plantilla.body },
      data: { secretCode: plantilla.secretCode },
    });
    return res.status(200).send({ message: 'Notification sent successfully' });
  } catch (error) {
    console.error('[aviso] error al enviar:', error && error.message);
    return res.status(500).send({ message: 'Error sending message' });
  }
};

module.exports = { enviarAvisoDePersonal, PLANTILLAS };
