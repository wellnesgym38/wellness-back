// src/services/horariosCoachService.js
// ============================================
// Horarios por coach y cupos (pilates, hidrogimnasia, hidroterapia, natación)
//
// Una CLASE es: coach + sucursal + día + hora + tipo de servicio. Si dos planes
// del mismo tipo ("Pilates 2 días" y "Pilates 3 días") tienen la misma clase,
// comparten los cupos: son las mismas personas en la misma sala.
// ============================================
const { query } = require("../../db");
const { DISCIPLINAS, disciplinaDeTipo } = require("../utils/disciplinas");
const { hoyLaPaz } = require("../utils/fechas");

const DIAS = ["", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
const MINUTOS_ANTES = 15;
const FIN_LEJANO = "9999-12-31";

const errorHttp = (statusCode, message) =>
  Object.assign(new Error(message), { statusCode });

const nombreHorario = (h) => `${DIAS[h.dia]} ${h.inicio}-${h.fin}`;

// Todo lo que vende, mueve fechas o cambia horarios pasa de a uno. Así dos
// cajas no pueden vender a la vez el último cupo.
const bloquearCupos = (db) =>
  db.query("SELECT pg_advisory_xact_lock(7102, 0)");

const COLUMNAS = `
  hc.id, hc.servicio_id, hc.empleado_id, hc.sucursal_id,
  hc.dia_semana AS dia,
  TO_CHAR(hc.hora_inicio, 'HH24:MI') AS inicio,
  TO_CHAR(hc.hora_fin, 'HH24:MI') AS fin,
  CONCAT(p.nombres, ' ', p.apellidos) AS coach,
  (e.estado = 1) AS coach_activo`;
const TABLAS = `
  horarios_coach hc
  INNER JOIN empleados e ON e.id = hc.empleado_id
  INNER JOIN personas p ON p.id = e.persona_id`;

// ============================================
// OCUPACIÓN: Map(horarioId → personas) del día más lleno del rango.
// No cuentan: anuladas, clientes eliminados, planes sin ingresos, ni la
// inscripción vieja en los días que ya cubre una más nueva (reemplazo).
// sinPersonas: clientes que se están inscribiendo ahora, para no contarles
// el lugar que van a renovar.
// ============================================
// soloEstePlan: sin sumar a los de otros planes que comparten la clase.
const ocupacion = async (
  db, horarioIds, desde, hasta, { sinPersonas = [], soloEstePlan = false } = {}
) => {
  if (horarioIds.length === 0) return new Map();
  const r = await db.query(
    `
    WITH clases AS (
      SELECT h.id, g.id AS horario_id, h.dia_semana, s.tipo_servicio_id
      FROM horarios_coach h
      INNER JOIN servicios s ON s.id = h.servicio_id
      INNER JOIN horarios_coach g
        ON g.empleado_id = h.empleado_id AND g.sucursal_id = h.sucursal_id
       AND g.dia_semana = h.dia_semana
       AND g.hora_inicio = h.hora_inicio AND g.hora_fin = h.hora_fin
      INNER JOIN servicios sg
        ON sg.id = g.servicio_id AND sg.tipo_servicio_id = s.tipo_servicio_id
      WHERE h.id = ANY($1::int[]) AND (NOT $5::boolean OR g.id = h.id)
    ),
    inscritos AS (
      SELECT c.id, c.dia_semana, c.tipo_servicio_id, i.id AS inscripcion_id,
             i.persona_id, i.sucursal_id,
             GREATEST(i.fecha_inicio::date, $2::date) AS desde,
             LEAST(i.fecha_vencimiento::date, $3::date) AS hasta
      FROM clases c
      INNER JOIN inscripcion_horarios ih ON ih.horario_id = c.horario_id
      INNER JOIN inscripciones i ON i.id = ih.inscripcion_id
      LEFT JOIN personas p ON p.id = i.persona_id
      WHERE i.estado = 1
        AND (i.ingresos_disponibles IS NULL OR i.ingresos_disponibles > 0)
        AND (p.id IS NULL OR p.estado = 0)
        AND i.fecha_inicio::date <= $3::date
        AND i.fecha_vencimiento::date >= $2::date
        AND (i.persona_id IS NULL OR NOT (i.persona_id = ANY($4::int[])))
    ),
    por_dia AS (
      SELECT x.id, d.dia, COUNT(*) AS personas
      FROM inscritos x
      CROSS JOIN LATERAL (
        -- Solo las fechas en que hay clase: la primera y luego cada 7 días
        SELECT (x.desde + ((x.dia_semana - EXTRACT(ISODOW FROM x.desde)::int + 7) % 7)
                + 7 * n) AS dia
        FROM generate_series(0, (x.hasta - x.desde) / 7) n
      ) d
      WHERE d.dia <= x.hasta
        AND NOT EXISTS (
          SELECT 1
          FROM inscripciones i2
          INNER JOIN servicios s2 ON s2.id = i2.servicio_id
          WHERE i2.persona_id = x.persona_id
            AND i2.id > x.inscripcion_id
            AND i2.estado = 1
            AND i2.sucursal_id = x.sucursal_id
            AND s2.tipo_servicio_id = x.tipo_servicio_id
            AND d.dia BETWEEN i2.fecha_inicio::date AND i2.fecha_vencimiento::date
        )
      GROUP BY x.id, d.dia
    )
    SELECT id, MAX(personas)::int AS personas FROM por_dia GROUP BY id
    `,
    [horarioIds, desde, hasta, sinPersonas, soloEstePlan]
  );
  return new Map(r.rows.map((f) => [f.id, f.personas]));
};

// ============================================
// COACHES que se pueden elegir en Servicios
// ============================================
const listarCoaches = async () => {
  const r = await query(
    `SELECT e.id, e.rol AS disciplina, e.sucursal_id AS "sucursalId",
            CONCAT(p.nombres, ' ', p.apellidos) AS nombre
     FROM empleados e
     INNER JOIN personas p ON p.id = e.persona_id
     WHERE e.estado = 1 AND e.rol = ANY($1::text[])
     ORDER BY p.nombres, p.apellidos`,
    [DISCIPLINAS]
  );
  return r.rows;
};

// ============================================
// Horarios vigentes de cada servicio (pantalla Servicios)
// ============================================
const horariosDeServicios = async (servicioIds = null) => {
  const r = await query(
    `SELECT ${COLUMNAS} FROM ${TABLAS}
     WHERE hc.estado = 1 AND ($1::int[] IS NULL OR hc.servicio_id = ANY($1::int[]))
     ORDER BY hc.dia_semana, hc.hora_inicio`,
    [servicioIds]
  );
  const ocupados = await ocupacion(
    { query },
    r.rows.map((h) => h.id),
    hoyLaPaz(),
    FIN_LEJANO
  );
  const porServicio = new Map();
  for (const h of r.rows) {
    if (!porServicio.has(h.servicio_id)) porServicio.set(h.servicio_id, []);
    porServicio.get(h.servicio_id).push({
      id: h.id,
      coachId: h.empleado_id,
      coach: h.coach,
      coachActivo: h.coach_activo,
      sucursalId: String(h.sucursal_id),
      dia: h.dia,
      inicio: h.inicio,
      fin: h.fin,
      inscritos: ocupados.get(h.id) || 0,
    });
  }
  return porServicio;
};

// ============================================
// Validar lo que llega del formulario de Servicios
// ============================================
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

const normalizarConfiguracion = ({ clasesPorSemana, cupoHorario, horariosCoach }) => {
  const clases = Number(clasesPorSemana);
  const cupo = Number(cupoHorario);
  if (!Number.isInteger(clases) || clases < 1 || clases > 30) {
    throw errorHttp(400, "Indica cuántas clases por semana incluye el servicio");
  }
  if (!Number.isInteger(cupo) || cupo < 1 || cupo > 500) {
    throw errorHttp(400, "Indica el cupo máximo de personas por horario");
  }
  if (!Array.isArray(horariosCoach) || horariosCoach.length === 0) {
    throw errorHttp(400, "Agrega al menos un horario de coach");
  }

  const horarios = horariosCoach.map((h) => ({
    id: Number(h.id) > 0 ? Number(h.id) : null,
    coachId: Number(h.coachId),
    sucursalId: Number(h.sucursalId),
    dia: Number(h.dia),
    inicio: String(h.inicio || "").slice(0, 5),
    fin: String(h.fin || "").slice(0, 5),
  }));

  for (const h of horarios) {
    if (!(h.coachId > 0) || !(h.sucursalId > 0)) {
      throw errorHttp(400, "Cada horario necesita un coach y una sucursal");
    }
    if (!Number.isInteger(h.dia) || h.dia < 1 || h.dia > 7) {
      throw errorHttp(400, "Hay un horario con un día inválido");
    }
    if (!HORA.test(h.inicio) || !HORA.test(h.fin) || h.inicio >= h.fin) {
      throw errorHttp(
        400,
        `${DIAS[h.dia]}: la hora de inicio debe ser menor a la hora de fin`
      );
    }
  }
  horarios.forEach((a, i) => {
    const b = horarios.slice(i + 1).find(
      (x) =>
        x.coachId === a.coachId && x.dia === a.dia &&
        x.inicio < a.fin && a.inicio < x.fin
    );
    if (b) {
      throw errorHttp(
        400,
        `Un mismo coach tiene dos clases que se cruzan: ${nombreHorario(a)} y ${nombreHorario(b)}`
      );
    }
  });
  return { clases, cupo, horarios };
};

// ============================================
// GUARDAR la configuración de un servicio (dentro de su transacción)
// config = null → el servicio deja de manejar horarios por coach
// ============================================
const guardarHorarios = async (db, servicioId, sucursales, config) => {
  await bloquearCupos(db);

  const antes = (
    await db.query(`SELECT cupo_horario FROM servicios WHERE id = $1`, [servicioId])
  ).rows[0];
  const actuales = (
    await db.query(
      `SELECT ${COLUMNAS} FROM ${TABLAS} WHERE hc.servicio_id = $1 AND hc.estado = 1`,
      [servicioId]
    )
  ).rows;
  const nuevos = config ? config.horarios : [];
  const ids = sucursales.map(Number);

  const mismoLugar = (a, h) =>
    a.sucursal_id === h.sucursalId && a.dia === h.dia &&
    a.inicio === h.inicio && a.fin === h.fin;

  // Un horario se conserva si no cambió de sucursal, día ni hora (el coach sí
  // puede cambiar: los inscritos siguen en su clase con el coach nuevo)
  const conservados = new Map();
  for (const h of nuevos) {
    const libre = actuales.filter(
      (a) => mismoLugar(a, h) && ![...conservados.values()].includes(a)
    );
    const actual =
      libre.find((a) => a.id === h.id) ||
      libre.find((a) => a.empleado_id === h.coachId);
    if (actual) conservados.set(h, actual);
  }

  const quitados = actuales.filter((a) => ![...conservados.values()].includes(a));
  if (quitados.length > 0) {
    // Solo los inscritos de ESTE servicio: los de otro plan siguen en el suyo
    const ocupados = await ocupacion(
      db, quitados.map((q) => q.id), hoyLaPaz(), FIN_LEJANO, { soloEstePlan: true }
    );
    const h = quitados.find((q) => ocupados.get(q.id));
    if (h) {
      throw errorHttp(
        409,
        `No se puede quitar ni cambiar ${nombreHorario(h)} de ${h.coach}: tiene clientes inscritos`
      );
    }
    await db.query(`UPDATE horarios_coach SET estado = 0 WHERE id = ANY($1::int[])`, [
      quitados.map((q) => q.id),
    ]);
  }

  await db.query(
    `UPDATE servicios SET clases_por_semana = $2, cupo_horario = $3 WHERE id = $1`,
    [servicioId, config ? config.clases : null, config ? config.cupo : null]
  );
  if (!config) return;

  for (const h of nuevos) {
    if (!ids.includes(h.sucursalId)) {
      throw errorHttp(
        400,
        `${nombreHorario(h)}: la sucursal del horario no está entre las del servicio`
      );
    }
    const actual = conservados.get(h);
    if (actual && actual.empleado_id === h.coachId) continue;

    const coach = await db.query(
      `SELECT 1 FROM empleados WHERE id = $1 AND estado = 1 AND rol = ANY($2::text[])`,
      [h.coachId, DISCIPLINAS]
    );
    if (coach.rows.length === 0) {
      throw errorHttp(400, `${nombreHorario(h)}: el coach no existe o está inactivo`);
    }
    if (actual) {
      await db.query(`UPDATE horarios_coach SET empleado_id = $2 WHERE id = $1`, [
        actual.id,
        h.coachId,
      ]);
    } else {
      await db.query(
        `INSERT INTO horarios_coach
           (servicio_id, empleado_id, sucursal_id, dia_semana, hora_inicio, hora_fin)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [servicioId, h.coachId, h.sucursalId, h.dia, h.inicio, h.fin]
      );
    }
  }

  // El coach no puede estar en dos clases distintas a la vez
  const cruce = await db.query(
    `SELECT TO_CHAR(a.hora_inicio, 'HH24:MI') AS inicio, TO_CHAR(a.hora_fin, 'HH24:MI') AS fin,
            a.dia_semana AS dia, so.nombre AS otro,
            TO_CHAR(b.hora_inicio, 'HH24:MI') AS inicio2, TO_CHAR(b.hora_fin, 'HH24:MI') AS fin2,
            CONCAT(p.nombres, ' ', p.apellidos) AS coach
     FROM horarios_coach a
     INNER JOIN servicios s ON s.id = a.servicio_id
     INNER JOIN horarios_coach b
       ON b.empleado_id = a.empleado_id AND b.dia_semana = a.dia_semana
      AND b.servicio_id <> a.servicio_id AND b.estado = 1
      AND b.hora_inicio < a.hora_fin AND a.hora_inicio < b.hora_fin
     INNER JOIN servicios so ON so.id = b.servicio_id AND so.estado IN (0, 1)
     INNER JOIN empleados e ON e.id = a.empleado_id
     INNER JOIN personas p ON p.id = e.persona_id
     WHERE a.servicio_id = $1 AND a.estado = 1
       AND NOT (b.sucursal_id = a.sucursal_id AND b.hora_inicio = a.hora_inicio
                AND b.hora_fin = a.hora_fin
                AND so.tipo_servicio_id IS NOT DISTINCT FROM s.tipo_servicio_id)
     LIMIT 1`,
    [servicioId]
  );
  if (cruce.rows.length > 0) {
    const c = cruce.rows[0];
    throw errorHttp(
      409,
      `${c.coach} ya da clase el ${DIAS[c.dia]} de ${c.inicio2} a ${c.fin2} en "${c.otro}" y se cruza con ${c.inicio}-${c.fin}`
    );
  }

  if (antes?.cupo_horario && config.cupo < antes.cupo_horario) {
    const guardados = (
      await db.query(
        `SELECT ${COLUMNAS} FROM ${TABLAS} WHERE hc.servicio_id = $1 AND hc.estado = 1`,
        [servicioId]
      )
    ).rows;
    const ocupados = await ocupacion(
      db, guardados.map((h) => h.id), hoyLaPaz(), FIN_LEJANO
    );
    const lleno = guardados.find((h) => (ocupados.get(h.id) || 0) > config.cupo);
    if (lleno) {
      throw errorHttp(
        409,
        `No se puede bajar el cupo a ${config.cupo}: ${nombreHorario(lleno)} de ${lleno.coach} ya tiene ${ocupados.get(lleno.id)} personas`
      );
    }
  }
};

// En un plan de pocos días, ¿alguna fecha cae en el día de la clase?
const hayClaseEntre = (dia, desde, hasta) => {
  const [a, b] = [desde, hasta].map((f) => Date.parse(`${f}T00:00:00Z`) / 864e5);
  const diaInicio = new Date(a * 864e5).getUTCDay() || 7;
  return a + ((dia - diaInicio + 7) % 7) <= b;
};

// ============================================
// DISPONIBILIDAD para la pantalla de inscripción
// ============================================
const disponibilidad = async ({ servicioId, sucursalId, desde, hasta, personaIds }) => {
  const r = await query(
    `SELECT ${COLUMNAS}, s.cupo_horario AS cupo
     FROM ${TABLAS}
     INNER JOIN servicios s ON s.id = hc.servicio_id
     WHERE hc.servicio_id = $1 AND hc.sucursal_id = $2 AND hc.estado = 1
       AND e.estado = 1 AND s.clases_por_semana IS NOT NULL
     ORDER BY p.nombres, p.apellidos, hc.dia_semana, hc.hora_inicio`,
    [servicioId, sucursalId]
  );
  const horarios = r.rows.filter((h) => hayClaseEntre(h.dia, desde, hasta));
  const ocupados = await ocupacion(
    { query }, horarios.map((h) => h.id), desde, hasta, { sinPersonas: personaIds }
  );
  return horarios.map((h) => ({
    id: h.id,
    coachId: h.empleado_id,
    coach: h.coach,
    dia: h.dia,
    inicio: h.inicio,
    fin: h.fin,
    cupo: h.cupo,
    libres: Math.max(0, h.cupo - (ocupados.get(h.id) || 0)),
  }));
};

// ============================================
// INSCRIPCIÓN: validar lo elegido, guardarlo y comprobar el cupo
// ============================================
const validarElegidos = async (db, servicio, sucursalId) => {
  const ids = [...new Set((servicio.horarioIds || []).map(Number))];
  const n = servicio.clases_por_semana;
  if (ids.length !== n || ids.some((id) => !Number.isInteger(id))) {
    throw errorHttp(
      400,
      `${servicio.nombre}: elige ${n} ${n === 1 ? "horario" : "horarios"} con el coach`
    );
  }
  const r = await db.query(
    `SELECT hc.id, hc.empleado_id FROM horarios_coach hc
     INNER JOIN empleados e ON e.id = hc.empleado_id AND e.estado = 1
     WHERE hc.id = ANY($1::int[]) AND hc.servicio_id = $2
       AND hc.sucursal_id = $3 AND hc.estado = 1`,
    [ids, servicio.id, sucursalId]
  );
  if (r.rows.length !== n) {
    throw errorHttp(
      409,
      `${servicio.nombre}: un horario elegido ya no está disponible. Vuelve a elegir.`
    );
  }
  if (new Set(r.rows.map((h) => h.empleado_id)).size > 1) {
    throw errorHttp(400, `${servicio.nombre}: los horarios deben ser del mismo coach`);
  }
  return ids;
};

const guardarElegidos = (db, inscripcionId, horarioIds) =>
  db.query(
    `INSERT INTO inscripcion_horarios (inscripcion_id, horario_id)
     SELECT $1, UNNEST($2::int[])`,
    [inscripcionId, horarioIds]
  );

// Se llama DESPUÉS de guardar: si alguien no cabe, la transacción se deshace
const comprobarCupo = async (db, inscripcionId) => {
  const r = await db.query(
    `SELECT ${COLUMNAS}, s.cupo_horario AS cupo, s.nombre AS servicio,
            TO_CHAR(i.fecha_inicio, 'YYYY-MM-DD') AS desde,
            TO_CHAR(i.fecha_vencimiento, 'YYYY-MM-DD') AS hasta
     FROM inscripcion_horarios ih
     INNER JOIN inscripciones i ON i.id = ih.inscripcion_id
     INNER JOIN servicios s ON s.id = i.servicio_id
     INNER JOIN (${TABLAS}) ON hc.id = ih.horario_id
     WHERE ih.inscripcion_id = $1`,
    [inscripcionId]
  );
  if (r.rows.length === 0) return;
  const { desde, hasta } = r.rows[0];
  const sinClase = r.rows.find((h) => !hayClaseEntre(h.dia, desde, hasta));
  if (sinClase) {
    throw errorHttp(
      400,
      `${sinClase.servicio}: ${nombreHorario(sinClase)} no cae dentro de las fechas del plan`
    );
  }
  const ocupados = await ocupacion(db, r.rows.map((h) => h.id), desde, hasta);
  const lleno = r.rows.find((h) => h.cupo && (ocupados.get(h.id) || 0) > h.cupo);
  if (lleno) {
    throw errorHttp(
      409,
      `${lleno.servicio}: ${nombreHorario(lleno)} con ${lleno.coach} no tiene cupo en esas fechas (máximo ${lleno.cupo} personas)`
    );
  }
};

// ============================================
// TRABAJADORES: ¿se puede quitar o desactivar a este coach?
// ============================================
const soltarCoach = async (db, empleadoId, { quitarHorarios }) => {
  await bloquearCupos(db);
  const r = await db.query(
    `SELECT ${COLUMNAS}, s.nombre AS servicio FROM ${TABLAS}
     INNER JOIN servicios s ON s.id = hc.servicio_id
     WHERE hc.empleado_id = $1 AND hc.estado = 1`,
    [empleadoId]
  );
  const ocupados = await ocupacion(
    db, r.rows.map((h) => h.id), hoyLaPaz(), FIN_LEJANO
  );
  const conGente = r.rows.find((h) => ocupados.get(h.id));
  if (conGente) {
    throw errorHttp(
      409,
      `${conGente.coach} tiene clientes inscritos (${conGente.servicio}, ${nombreHorario(conGente)}). Primero cambia el coach de esos horarios en Servicios.`
    );
  }
  if (quitarHorarios) {
    await db.query(`UPDATE horarios_coach SET estado = 0 WHERE empleado_id = $1`, [
      empleadoId,
    ]);
  }
};

// ============================================
// ACCESO: horarios que eligió el cliente y si ahora le toca clase
// ============================================
const horariosDeInscripcion = async (inscripcionId) =>
  (
    await query(
      `SELECT hc.dia_semana AS dia, TO_CHAR(hc.hora_inicio, 'HH24:MI') AS inicio,
              TO_CHAR(hc.hora_fin, 'HH24:MI') AS fin
       FROM inscripcion_horarios ih
       INNER JOIN horarios_coach hc ON hc.id = ih.horario_id
       WHERE ih.inscripcion_id = $1
       ORDER BY hc.dia_semana, hc.hora_inicio`,
      [inscripcionId]
    )
  ).rows;

const aMinutos = (hora) => {
  const [h, m] = hora.split(":").map(Number);
  return h * 60 + m;
};

const claseDeAhora = (horarios, ahora) => {
  const dia = ahora.getDay() === 0 ? 7 : ahora.getDay();
  const minutos = ahora.getHours() * 60 + ahora.getMinutes();
  // Con dos clases seguidas, desde 15 min antes ya cuenta la segunda
  const clase = [...horarios].reverse().find(
    (h) =>
      h.dia === dia &&
      minutos >= aMinutos(h.inicio) - MINUTOS_ANTES &&
      minutos <= aMinutos(h.fin)
  );
  if (clase) {
    const abre = Math.max(0, aMinutos(clase.inicio) - MINUTOS_ANTES);
    return {
      valid: true,
      // Desde esta hora un ingreso cuenta como el de esta clase
      desde: `${String(Math.floor(abre / 60)).padStart(2, "0")}:${String(abre % 60).padStart(2, "0")}`,
    };
  }
  return {
    valid: false,
    reason: `No es su horario de clase. Sus horarios: ${horarios.map(nombreHorario).join(", ")}`,
  };
};

// Texto para la lista de miembros. `inscripcion` es la columna con el id.
const sqlTextoHorario = (inscripcion) => `(
  SELECT CONCAT(MIN(CONCAT(pc.nombres, ' ', pc.apellidos)), ': ',
    STRING_AGG(
      (ARRAY['Lun','Mar','Mié','Jue','Vie','Sáb','Dom'])[hc.dia_semana]
        || ' ' || TO_CHAR(hc.hora_inicio, 'HH24:MI') || '-' || TO_CHAR(hc.hora_fin, 'HH24:MI'),
      ', ' ORDER BY hc.dia_semana, hc.hora_inicio))
  FROM inscripcion_horarios ih
  INNER JOIN horarios_coach hc ON hc.id = ih.horario_id
  INNER JOIN empleados ec ON ec.id = hc.empleado_id
  INNER JOIN personas pc ON pc.id = ec.persona_id
  WHERE ih.inscripcion_id = ${inscripcion}
  HAVING COUNT(*) > 0
)`;

module.exports = {
  disciplinaDeTipo,
  bloquearCupos,
  listarCoaches,
  horariosDeServicios,
  normalizarConfiguracion,
  guardarHorarios,
  disponibilidad,
  validarElegidos,
  guardarElegidos,
  comprobarCupo,
  soltarCoach,
  horariosDeInscripcion,
  claseDeAhora,
  sqlTextoHorario,
};
