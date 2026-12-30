// ============================================
// Clases con coach, horario y cupo propios.
// La clave es también el cargo del trabajador (empleados.rol).
// En la web hay una copia de esta regla: src/lib/disciplinas.ts
// ============================================
const DISCIPLINAS = ["pilates", "hidrogimnasia", "hidroterapia", "natacion"];

const sinTildes = (texto) =>
  String(texto || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

// "Clases de Natación" → "natacion"; cualquier otro tipo → null
const disciplinaDeTipo = (nombreTipo) =>
  DISCIPLINAS.find((d) => sinTildes(nombreTipo).includes(d)) || null;

module.exports = { DISCIPLINAS, disciplinaDeTipo };
