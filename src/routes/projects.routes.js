const express = require('express');
const ctrl = require('../controllers/projects.controller');

const router = express.Router();

router.get('/', ctrl.list);          // GET /api/projects
router.get('/:id', ctrl.getOne);     // GET /api/projects/:id

module.exports = router;
