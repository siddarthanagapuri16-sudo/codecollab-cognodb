const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/graph.service');

exports.recommendSkills = asyncHandler(async (req, res) => {
  const { hops, limit } = req.query;
  const recommendations = await service.recommendSkills(req.params.devId, { hops, limit });
  res.json(recommendations);
});

exports.shortestPath = asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  if (!from || !to) {
    return res.status(400).json({ error: 'bad_request', message: 'Both "from" and "to" developer ids are required.' });
  }
  if (from === to) {
    return res.status(400).json({ error: 'bad_request', message: '"from" and "to" must be different developers.' });
  }
  const path = await service.shortestCollaborationPath(from, to);
  if (!path) {
    return res.status(404).json({ error: 'no_path', message: 'No collaboration path exists between these developers.' });
  }
  res.json(path);
});

exports.teamBuilder = asyncHandler(async (req, res) => {
  const team = await service.teamBuilder(req.params.projectId);
  if (!team) return res.status(404).json({ error: 'not_found', message: 'Project not found' });
  res.json(team);
});
