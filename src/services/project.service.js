const { getSession } = require('../config/db');
const { recordsToObjects } = require('../utils/neo4jMappers');

async function listProjects() {
  const session = getSession('READ');
  try {
    const result = await session.executeRead((tx) =>
      tx.run(
        `MATCH (p:Project)
         OPTIONAL MATCH (p)-[:REQUIRES_SKILL]->(s:Skill)
         WITH p, collect(DISTINCT s.name) AS requiredSkills
         OPTIONAL MATCH (p)<-[:WORKED_ON]-(d:Developer)
         RETURN p.id AS id, p.name AS name, p.description AS description,
                p.domain AS domain, p.status AS status,
                requiredSkills, count(DISTINCT d) AS teamSize
         ORDER BY p.name`
      )
    );
    return recordsToObjects(result.records);
  } finally {
    await session.close();
  }
}

/**
 * Project detail: required skills + the current team (with each member's role).
 * Used both for the project page and as the input to the team-builder query.
 */
async function getProjectById(id) {
  const session = getSession('READ');
  try {
    const result = await session.executeRead((tx) =>
      tx.run(
        `MATCH (p:Project {id: $id})
         OPTIONAL MATCH (p)-[:REQUIRES_SKILL]->(s:Skill)
         WITH p, collect(DISTINCT {name: s.name, category: s.category}) AS requiredSkills
         OPTIONAL MATCH (p)<-[w:WORKED_ON]-(d:Developer)
         WITH p, requiredSkills, collect(DISTINCT {id: d.id, name: d.name, role: w.role}) AS team
         RETURN p.id AS id, p.name AS name, p.description AS description,
                p.domain AS domain, p.status AS status, requiredSkills, team`,
        { id }
      )
    );
    if (result.records.length === 0) return null;
    return recordsToObjects(result.records)[0];
  } finally {
    await session.close();
  }
}

module.exports = { listProjects, getProjectById };
