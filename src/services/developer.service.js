const { getSession } = require('../config/db');
const { recordsToObjects } = require('../utils/neo4jMappers');

/**
 * List developers, optionally filtered by name search and/or a specific skill.
 * One-hop traversal (Developer -> HAS_SKILL -> Skill) aggregated per developer.
 */
async function listDevelopers({ skill, search } = {}) {
  const session = getSession('READ');
  try {
    const result = await session.executeRead((tx) =>
      tx.run(
        `MATCH (d:Developer)
         WHERE $search IS NULL OR toLower(d.name) CONTAINS toLower($search)
         OPTIONAL MATCH (d)-[:HAS_SKILL]->(s:Skill)
         WITH d, collect(DISTINCT s.name) AS skills
         WHERE $skill IS NULL OR $skill IN skills
         RETURN d.id AS id, d.name AS name, d.bio AS bio,
                d.yearsExperience AS yearsExperience, d.avatarColor AS avatarColor,
                skills
         ORDER BY d.name`,
        { skill: skill || null, search: search || null }
      )
    );
    return recordsToObjects(result.records);
  } finally {
    await session.close();
  }
}

/**
 * Full profile for one developer: skills (with level), projects (with role),
 * and direct collaborators. Three independent one-hop fan-outs from the same
 * anchor node, aggregated with `collect()` so the whole profile comes back
 * as a single row instead of a cross-product of rows.
 */
async function getDeveloperById(id) {
  const session = getSession('READ');
  try {
    const result = await session.executeRead((tx) =>
      tx.run(
        `MATCH (d:Developer {id: $id})
         OPTIONAL MATCH (d)-[hs:HAS_SKILL]->(s:Skill)
         WITH d, collect(DISTINCT {name: s.name, category: s.category, level: hs.level}) AS skills
         OPTIONAL MATCH (d)-[w:WORKED_ON]->(p:Project)
         WITH d, skills, collect(DISTINCT {id: p.id, name: p.name, role: w.role, domain: p.domain}) AS projects
         OPTIONAL MATCH (d)-[c:COLLABORATED_WITH]-(other:Developer)
         WITH d, skills, projects,
              collect(DISTINCT {id: other.id, name: other.name, projectsTogether: c.projectCount}) AS collaborators
         RETURN d.id AS id, d.name AS name, d.email AS email, d.bio AS bio,
                d.yearsExperience AS yearsExperience, d.avatarColor AS avatarColor,
                skills, projects, collaborators`,
        { id }
      )
    );
    if (result.records.length === 0) return null;
    return recordsToObjects(result.records)[0];
  } finally {
    await session.close();
  }
}

module.exports = { listDevelopers, getDeveloperById };
