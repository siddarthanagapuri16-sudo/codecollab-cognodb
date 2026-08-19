const express = require('express');
const ctrl = require('../controllers/graph.controller');

const router = express.Router();

router.get('/recommend/:devId', ctrl.recommendSkills); // GET /api/graph/recommend/:devId?hops=2&limit=8
router.get('/path', ctrl.shortestPath);                 // GET /api/graph/path?from=&to=
router.get('/team/:projectId', ctrl.teamBuilder);        // GET /api/graph/team/:projectId

module.exports = router;
