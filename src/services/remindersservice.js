// src/services/remindersservice.js
// Recordatorios por WhatsApp: bienvenida y vencimiento.
// Cada envío queda registrado en recordatorios_enviados (una vez por
// inscripción y tipo), así la persona ya no vuelve a aparecer en la lista.
const { query } = require("../../db");
const { hoyLaPaz, sumarDias } = require("../utils/fechas");

// Días hacia atrás en los que todavía se puede dar la bienvenida
const DIAS_BIENVENIDA = 3;
// Días hacia adelante para avisar del vencimiento
const DIAS_VENCIMIENTO = 3;

const TIPOS = ["bienvenida", "vencimiento"];

const formatoFecha = (fecha) => {
  const d = new Date(fecha);
  const dia = String(d.getUTCDate()).padStart(2, "0");
  const mes = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${dia}/${mes}/${d.getUTCFullYear()}`;
};

// Bienvenida: primera inscripción de la persona en la sucursal, de los
// últimos días, a la que todavía no se le envió el mensaje
const getNewMembers = async (sucursalId) => {
  const hoy = hoyLaPaz();
  const desde = sumarDias(hoy, -(DIAS_BIENVENIDA - 1));

  const result = await query(
    `
    SELECT
      i.id AS "inscripcionId",
      p.id AS "personaId",
      p.nombres,
      CONCAT(p.nombres, ' ', p.apellidos) AS nombre,
      p.telefono,
      s.nombre AS servicio,
      i.fecha_inicio AS "fechaInicio"
    FROM inscripciones i
    INNER JOIN personas p ON p.id = i.persona_id
    INNER JOIN servicios s ON s.id = i.servicio_id
    WHERE i.sucursal_id = $1
      AND i.estado = 1
      AND i.fecha_inicio BETWEEN $2::date AND $3::date
      AND NOT EXISTS (
        SELECT 1 FROM inscripciones i2
        WHERE i2.persona_id = i.persona_id
          AND i2.sucursal_id = i.sucursal_id
          AND i2.fecha_inicio < i.fecha_inicio
      )
      AND NOT EXISTS (
        SELECT 1 FROM recordatorios_enviados r
        WHERE r.persona_id = i.persona_id
          AND r.sucursal_id = i.sucursal_id
          AND r.tipo = 'bienvenida'
      )
    ORDER BY i.fecha_inicio DESC, p.nombres
    `,
    [sucursalId, desde, hoy]
  );

  // Una sola bienvenida por persona aunque se inscriba a varios servicios
  const vistos = new Set();
  return result.rows
    .filter((r) => !vistos.has(r.personaId) && vistos.add(r.personaId))
    .map((r) => ({
      id: `bienvenida_${r.inscripcionId}`,
      inscripcionId: r.inscripcionId,
      personaId: r.personaId,
      nombre: r.nombre,
      telefono: r.telefono || "",
      servicio: r.servicio,
      fechaRegistro: formatoFecha(r.fechaInicio),
      mensaje:
        `¡Bienvenido/a a WELLNESS GYM ${r.nombres}! 🏋️‍♂️ ` +
        `Estamos emocionados de tenerte en nuestra familia fitness. ` +
        `Tu membresía ${r.servicio} está activa. ¡Comencemos a entrenar! 🔥`,
    }));
};

// Vencimiento: inscripciones activas que vencen en los próximos días, que
// no fueron renovadas y a las que todavía no se les avisó
const getExpiringMembers = async (sucursalId) => {
  const hoy = hoyLaPaz();
  const hasta = sumarDias(hoy, DIAS_VENCIMIENTO);

  const result = await query(
    `
    SELECT
      i.id AS "inscripcionId",
      p.id AS "personaId",
      p.nombres,
      CONCAT(p.nombres, ' ', p.apellidos) AS nombre,
      p.telefono,
      s.nombre AS servicio,
      i.fecha_vencimiento AS "fechaVencimiento",
      (i.fecha_vencimiento - $2::date) AS "diasRestantes"
    FROM inscripciones i
    INNER JOIN personas p ON p.id = i.persona_id
    INNER JOIN servicios s ON s.id = i.servicio_id
    WHERE i.sucursal_id = $1
      AND i.estado = 1
      AND i.fecha_vencimiento BETWEEN $2::date AND $3::date
      AND NOT EXISTS (
        SELECT 1 FROM inscripciones i2
        WHERE i2.persona_id = i.persona_id
          AND i2.servicio_id = i.servicio_id
          AND i2.estado = 1
          AND i2.fecha_vencimiento > i.fecha_vencimiento
      )
      AND NOT EXISTS (
        SELECT 1 FROM recordatorios_enviados r
        WHERE r.inscripcion_id = i.id AND r.tipo = 'vencimiento'
      )
    ORDER BY i.fecha_vencimiento, p.nombres
    `,
    [sucursalId, hoy, hasta]
  );

  return result.rows.map((r) => ({
    id: `vencimiento_${r.inscripcionId}`,
    inscripcionId: r.inscripcionId,
    personaId: r.personaId,
    nombre: r.nombre,
    telefono: r.telefono || "",
    servicio: r.servicio,
    fechaVencimiento: formatoFecha(r.fechaVencimiento),
    diasRestantes: Number(r.diasRestantes),
    mensaje:
      `¡Hola ${r.nombres}! 👋 Tu membresía ${r.servicio} en WELLNESS GYM ` +
      `vence el ${formatoFecha(r.fechaVencimiento)}. ` +
      `¡Renuévala para seguir entrenando sin interrupciones! 💪`,
  }));
};

// Registra que se envió el recordatorio (si ya estaba, no hace nada)
const marcarEnviado = async ({ inscripcionId, tipo, sucursalId, usuarioId }) => {
  if (!TIPOS.includes(tipo)) {
    const error = new Error("Tipo de recordatorio inválido");
    error.statusCode = 400;
    throw error;
  }

  const insc = await query(
    `SELECT id, persona_id, sucursal_id FROM inscripciones WHERE id = $1`,
    [inscripcionId]
  );
  const fila = insc.rows[0];
  if (!fila || Number(fila.sucursal_id) !== Number(sucursalId)) {
    const error = new Error("La inscripción no pertenece a esta sucursal");
    error.statusCode = 404;
    throw error;
  }

  await query(
    `
    INSERT INTO recordatorios_enviados
      (inscripcion_id, persona_id, sucursal_id, tipo, usuario_id)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (inscripcion_id, tipo) DO NOTHING
    `,
    [fila.id, fila.persona_id, fila.sucursal_id, tipo, usuarioId || null]
  );
  return { success: true };
};

module.exports = {
  getNewMembers,
  getExpiringMembers,
  marcarEnviado,
};
