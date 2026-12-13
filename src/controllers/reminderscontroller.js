const remindersService = require("../services/remindersservice");

const getNewMembers = async (req, res) => {
  try {
    res.json(await remindersService.getNewMembers(req.params.sucursalId));
  } catch (error) {
    console.error("Error en getNewMembers:", error);
    res.status(500).json({ message: "Error al obtener nuevos miembros" });
  }
};

const getExpiringMembers = async (req, res) => {
  try {
    res.json(await remindersService.getExpiringMembers(req.params.sucursalId));
  } catch (error) {
    console.error("Error en getExpiringMembers:", error);
    res.status(500).json({
      message: "Error al obtener miembros con membresías próximas a vencer",
    });
  }
};

const marcarEnviado = async (req, res) => {
  try {
    const inscripcionId = Number(req.body?.inscripcionId);
    if (!Number.isInteger(inscripcionId) || inscripcionId <= 0) {
      return res.status(400).json({ message: "Inscripción inválida" });
    }
    const resultado = await remindersService.marcarEnviado({
      inscripcionId,
      tipo: req.body?.tipo,
      sucursalId: req.params.sucursalId,
      usuarioId: req.user?.idusuario,
    });
    res.json(resultado);
  } catch (error) {
    console.error("Error en marcarEnviado:", error);
    res
      .status(error.statusCode || 500)
      .json({ message: error.statusCode ? error.message : "Error al registrar el envío" });
  }
};

module.exports = {
  getNewMembers,
  getExpiringMembers,
  marcarEnviado,
};
