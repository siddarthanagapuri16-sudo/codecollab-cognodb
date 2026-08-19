const express = require('express');
const ctrl = require('../controllers/skills.controller');

const router = express.Router();

router.get('/', ctrl.list);                   // GET /api/skills
router.get('/:name/neighborhood', ctrl.neighborhood); // GET /api/skills/:name/neighborhood?hops=2

module.exports = router;
