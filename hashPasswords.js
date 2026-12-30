require('dotenv').config();
const { Pool } = require('pg');
const bcrypt = require('bcrypt');

// Conexión: se toma del archivo .env (nunca escribir credenciales aquí)
const pool = new Pool({
  user: process.env.DB_USER,
  host: process.env.DB_HOST,
  database: process.env.DB_NAME,
  password: process.env.DB_PASSWORD,
  port: process.env.DB_PORT,
});

async function query(text, params) {
  const client = await pool.connect();
  try {
    const result = await client.query(text, params);
    return result;
  } finally {
    client.release();
  }
}

async function hashAllPasswords() {
  try {
    console.log("Iniciando proceso de hashing de contraseñas...");

    // Obtener todos los usuarios de la tabla usuarios
    const usuariosResult = await query(`
      SELECT id, username, password_hash 
      FROM usuarios 
      WHERE password_hash NOT LIKE '$2b$%' OR password_hash IS NULL
    `);

    console.log(`Encontrados ${usuariosResult.rows.length} usuarios para actualizar`);

    for (const user of usuariosResult.rows) {
      // Si no tiene contraseña, usar el username como contraseña por defecto
      const plainPassword = user.password_hash || user.username;
      const hashedPassword = await bcrypt.hash(plainPassword, 10);
      
      await query("UPDATE usuarios SET password_hash = $1 WHERE id = $2", [
        hashedPassword,
        user.id,
      ]);
      console.log(`Actualizado usuario ID: ${user.id} (${user.username})`);
    }

    // Obtener todos los usuarios de la tabla usuarios_clientes
    const clientesResult = await query(`
      SELECT id, username, password_hash 
      FROM usuarios_clientes 
      WHERE password_hash NOT LIKE '$2b$%' OR password_hash IS NULL
    `);

    console.log(`Encontrados ${clientesResult.rows.length} usuarios clientes para actualizar`);

    for (const user of clientesResult.rows) {
      // Si no tiene contraseña, usar el username como contraseña por defecto
      const plainPassword = user.password_hash || user.username;
      const hashedPassword = await bcrypt.hash(plainPassword, 10);
      
      await query("UPDATE usuarios_clientes SET password_hash = $1 WHERE id = $2", [
        hashedPassword,
        user.id,
      ]);
      console.log(`Actualizado usuario cliente ID: ${user.id} (${user.username})`);
    }

    console.log("Proceso de hashing completado exitosamente");
  } catch (error) {
    console.error("Error al hashear contraseñas:", error);
  } finally {
    await pool.end();
    process.exit();
  }
}

hashAllPasswords();