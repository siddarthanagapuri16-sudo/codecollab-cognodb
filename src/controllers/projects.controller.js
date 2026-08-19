const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/project.service');

exports.list = asyncHandler(async (req, res) => {
  const projects = await service.listProjects();
  res.json(projects);
});

exports.getOne = asyncHandler(async (req, res) => {
  const project = await service.getProjectById(req.params.id);
  if (!project) return res.status(404).json({ error: 'not_found', message: 'Project not found' });
  res.json(project);
});
