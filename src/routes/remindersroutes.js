const express = require("express");
const router = express.Router();
const { paramSucursal } = require("../middleware/seguridad");
const remindersController = require("../controllers/reminderscontroller");

router.param("sucursalId", paramSucursal);

// Recordatorios por WhatsApp (bienvenida y vencimiento)
router.get("/new-members/:sucursalId", remindersController.getNewMembers);
router.get("/expiring-members/:sucursalId", remindersController.getExpiringMembers);
// Registra el envío: la persona deja de aparecer en la lista
router.post("/:sucursalId/sent", remindersController.marcarEnviado);

module.exports = router;
