// src/services/sidebarPasswordService.js
const db = require("../../db");
const bcrypt = require("bcrypt");

const changePassword = async (userId, currentPassword, newPassword) => {
  // Son consultas sueltas: con una transacción, las salidas anticipadas
  // (contraseña incorrecta, etc.) devolvían la conexión sin cerrarla.
  try {
    // 1. Obtener la contraseña actual del usuario
    const userQuery = `
      SELECT u.id, u.password_hash, e.rol, p.nombres, p.apellidos 
      FROM usuarios u
      INNER JOIN empleados e ON u.empleado_id = e.id
      INNER JOIN personas p ON e.persona_id = p.id
      WHERE u.id = $1
    `;

    const userResult = await db.query(userQuery, [userId]);


    if (userResult.rows.length === 0) {
      return {
        success: false,
        message: "Usuario no encontrado",
      };
    }

    const user = userResult.rows[0];

    // 2. Verificar la contraseña actual
    const passwordMatch = await bcrypt.compare(
      currentPassword,
      user.password_hash,
    );


    if (!passwordMatch) {
      return {
        success: false,
        message: "La contraseña actual es incorrecta",
      };
    }

    // 3. Verificar que la nueva contraseña sea diferente
    const samePassword = await bcrypt.compare(newPassword, user.password_hash);

    if (samePassword) {
      return {
        success: false,
        message: "La nueva contraseña debe ser diferente a la actual",
      };
    }

    // 4. Hashear la nueva contraseña
    const hashedPassword = await bcrypt.hash(newPassword, 10);

    // 5. Actualizar la contraseña
    await db.query("UPDATE usuarios SET password_hash = $1 WHERE id = $2", [
      hashedPassword,
      userId,
    ]);


    // 6. Registrar el cambio en un log
    try {
      await db.query(`
        CREATE TABLE IF NOT EXISTS cambios_password (
          id SERIAL PRIMARY KEY,
          usuario_id INTEGER NOT NULL,
          fecha_cambio TIMESTAMP NOT NULL DEFAULT NOW(),
          descripcion TEXT
        )
      `);

      await db.query(
        `INSERT INTO cambios_password (usuario_id, fecha_cambio, descripcion) 
         VALUES ($1, NOW(), $2)`,
        [
          userId,
          `Usuario ${user.nombres} ${user.apellidos} (${user.rol}) cambió su contraseña`,
        ],
      );
    } catch (logError) {
      console.log("Log table error (non-critical):", logError.message);
    }

    return {
      success: true,
      message: "Contraseña actualizada exitosamente",
    };
  } catch (error) {
    console.error("Error in changePassword service:", error);

    return {
      success: false,
      message: "No se pudo cambiar la contraseña. Intenta de nuevo.",
    };
  }
};

module.exports = {
  changePassword,
};
