const cron = require("node-cron");
const { pool } = require("../../db");
const { hoyLaPaz } = require("../utils/fechas");

// ============================================
// ESTADOS DE INSCRIPCIONES (activo / inactivo)
// ============================================
// Una inscripción está ACTIVA solo si se cumplen las tres cosas:
//   - ya empezó        (fecha_inicio <= HOY)
//   - no venció        (fecha_vencimiento >= HOY)
//   - le quedan ingresos (ingresos_disponibles NULL = ilimitado, o > 0)
// Si falla cualquiera → INACTIVA, sin importar las otras.
//
// Excepción: una inscripción reemplazada por otra más nueva del mismo tipo
// (que está vigente) no se reactiva aunque sus fechas sigan vigentes.
//
// Cuándo se recalcula:
//   - Al arrancar el servidor.
//   - Con la primera petición de cada día (Render duerme el servidor y el
//     cron de madrugada no siempre corre).
//   - Cron cada hora, por si el servidor sigue despierto al cambiar el día.
//   - Al cambiar las fechas de una inscripción (memberslistservice).
//
// Solo se tocan filas con estado = 1 (las eliminadas se ignoran).
// ============================================

const ESTADO_INSCRIPCION_FILA = 1;
const CRON_EXPRESSION = "5 * * * *"; // minuto 5 de cada hora
const TIMEZONE = "America/La_Paz";

// Condición SQL de "vigente" para una inscripción con alias `i` y la fecha
// de hoy en el parámetro `$hoy`.
const condicionVigente = (hoy) => `(
  i.fecha_inicio <= ${hoy}
  AND i.fecha_vencimiento >= ${hoy}
  AND (i.ingresos_disponibles IS NULL OR i.ingresos_disponibles > 0)
)`;

async function actualizarEstadosInscripciones(db = pool) {
  const inicio = Date.now();
  const hoy = hoyLaPaz();

  // 1. Activas que ya no deberían estarlo: vencidas, sin ingresos o que
  //    todavía no empiezan (p. ej. si les movieron la fecha de inicio).
  const inactivadas = await db.query(
    `
    UPDATE inscripciones i
    SET estado_inscripcion = 'inactivo'
    WHERE i.estado = $1
      AND i.estado_inscripcion = 'activo'
      AND NOT ${condicionVigente("$2::date")}
    RETURNING i.id
    `,
    [ESTADO_INSCRIPCION_FILA, hoy]
  );

  // 2. Inactivas que sí están vigentes: futuras que ya comenzaron o a las
  //    que les ampliaron la fecha de vencimiento (permisos / reposición).
  //    No se reactiva una que fue reemplazada por otra más nueva del mismo
  //    tipo de servicio que está vigente.
  const activadas = await db.query(
    `
    UPDATE inscripciones i
    SET estado_inscripcion = 'activo'
    FROM servicios s
    WHERE s.id = i.servicio_id
      AND i.estado = $1
      AND (i.estado_inscripcion IS NULL OR i.estado_inscripcion <> 'activo')
      AND ${condicionVigente("$2::date")}
      AND NOT EXISTS (
        SELECT 1
        FROM inscripciones i2
        INNER JOIN servicios s2 ON s2.id = i2.servicio_id
        WHERE i2.persona_id = i.persona_id
          AND i2.id > i.id
          AND i2.estado = $1
          AND s2.tipo_servicio_id IS NOT DISTINCT FROM s.tipo_servicio_id
          -- Si cualquiera de las dos vale en todas las sucursales, compiten
          AND (i2.sucursal_id = i.sucursal_id
               OR s2.multisucursal = TRUE OR s.multisucursal = TRUE)
          -- Las filas de la misma compra en otras sucursales no se reemplazan
          AND NOT (
            s.multisucursal = TRUE
            AND i2.servicio_id = i.servicio_id
            AND i2.sucursal_id <> i.sucursal_id
            AND i2.fecha_inicio = i.fecha_inicio
            AND i2.fecha_vencimiento = i.fecha_vencimiento
          )
          AND i2.fecha_inicio <= $2::date
          AND i2.fecha_vencimiento >= $2::date
      )
    RETURNING i.id
    `,
    [ESTADO_INSCRIPCION_FILA, hoy]
  );

  const total = inactivadas.rowCount + activadas.rowCount;
  if (total > 0) {
    console.log(
      `⏰ Estados de inscripciones (${hoy}): ${inactivadas.rowCount} inactivada(s), ${activadas.rowCount} activada(s) en ${Date.now() - inicio}ms`
    );
  }

  return {
    success: true,
    fecha: hoy,
    inactivadas: inactivadas.rowCount,
    activadas: activadas.rowCount,
  };
}

// ============================================
// Recalcular una sola vez por día (la primera petición del día espera)
// ============================================
let ultimoDiaSincronizado = null;
let sincronizacionEnCurso = null;

function asegurarEstadosAlDia() {
  const hoy = hoyLaPaz();
  if (ultimoDiaSincronizado === hoy) return Promise.resolve();
  if (!sincronizacionEnCurso) {
    sincronizacionEnCurso = actualizarEstadosInscripciones()
      .then(() => {
        ultimoDiaSincronizado = hoy;
      })
      .catch((error) => {
        console.error(
          "❌ Error al actualizar estados de inscripciones:",
          error.message
        );
      })
      .finally(() => {
        sincronizacionEnCurso = null;
      });
  }
  return sincronizacionEnCurso;
}

// Middleware: antes de atender, los estados quedan al día
function estadosAlDiaMiddleware(req, res, next) {
  asegurarEstadosAlDia().then(() => next(), () => next());
}

// ============================================
// PROGRAMAR CRON
// ============================================
function startInscripcionesCron() {
  asegurarEstadosAlDia();

  const task = cron.schedule(
    CRON_EXPRESSION,
    () => {
      actualizarEstadosInscripciones()
        .then(() => {
          ultimoDiaSincronizado = hoyLaPaz();
        })
        .catch((error) =>
          console.error(
            "❌ Error al actualizar estados de inscripciones:",
            error.message
          )
        );
    },
    { scheduled: true, timezone: TIMEZONE }
  );

  console.log(
    `🕐 Cron de inscripciones programado: "${CRON_EXPRESSION}" (${TIMEZONE})`
  );

  return task;
}

async function runNow() {
  return await actualizarEstadosInscripciones();
}

module.exports = {
  startInscripcionesCron,
  actualizarEstadosInscripciones,
  asegurarEstadosAlDia,
  estadosAlDiaMiddleware,
  condicionVigente,
  runNow,
};
