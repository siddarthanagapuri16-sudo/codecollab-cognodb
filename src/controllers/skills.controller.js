const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/skill.service');

exports.list = asyncHandler(async (req, res) => {
  const skills = await service.listSkills();
  res.json(skills);
});

exports.neighborhood = asyncHandler(async (req, res) => {
  const { hops } = req.query;
  const neighborhood = await service.getSkillNeighborhood(req.params.name, hops);
  res.json(neighborhood);
});
