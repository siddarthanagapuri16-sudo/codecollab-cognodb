const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/developer.service');

exports.list = asyncHandler(async (req, res) => {
  const { skill, search } = req.query;
  const developers = await service.listDevelopers({ skill, search });
  res.json(developers);
});

exports.getOne = asyncHandler(async (req, res) => {
  const developer = await service.getDeveloperById(req.params.id);
  if (!developer) return res.status(404).json({ error: 'not_found', message: 'Developer not found' });
  res.json(developer);
});
