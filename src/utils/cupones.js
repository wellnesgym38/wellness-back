// src/utils/cupones.js
const { hoyLaPaz } = require("./fechas");

// Las columnas DATE llegan de pg como Date a medianoche local del servidor
const aYMD = (fecha) => {
  if (!(fecha instanceof Date)) return String(fecha).slice(0, 10);
  const m = String(fecha.getMonth() + 1).padStart(2, "0");
  const d = String(fecha.getDate()).padStart(2, "0");
  return `${fecha.getFullYear()}-${m}-${d}`;
};

// Vigencia por día de La Paz (el servidor está en UTC: desde las 20:00 de
// Bolivia ya es "mañana" y el cupón vencía 4 horas antes) y límite de usos.
const validarVigenciaCupon = (cupon) => {
  const hoy = hoyLaPaz();
  if (hoy < aYMD(cupon.fecha_inicio)) {
    throw new Error("El cupón aún no está vigente");
  }
  if (hoy > aYMD(cupon.fecha_fin)) {
    throw new Error("El cupón ha expirado");
  }
  if (cupon.usos_maximos > 0 && cupon.usos >= cupon.usos_maximos) {
    throw new Error("El cupón ha alcanzado su límite de usos");
  }
};

module.exports = { validarVigenciaCupon };
