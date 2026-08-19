const express = require('express');
const ctrl = require('../controllers/developers.controller');

const router = express.Router();

router.get('/', ctrl.list);          // GET /api/developers?search=&skill=
router.get('/:id', ctrl.getOne);     // GET /api/developers/:id

module.exports = router;
