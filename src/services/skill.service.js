const { getSession } = require('../config/db');
const { recordsToObjects } = require('../utils/neo4jMappers');

async function listSkills() {
  const session = getSession('READ');
  try {
    const result = await session.executeRead((tx) =>
      tx.run(
        `MATCH (s:Skill)
         OPTIONAL MATCH (s)<-[:HAS_SKILL]-(d:Developer)
         RETURN s.name AS name, s.category AS category, count(DISTINCT d) AS developerCount
         ORDER BY s.category, s.name`
      )
    );
    return recordsToObjects(result.records);
  } finally {
    await session.close();
  }
}

/**
 * Skills "near" a given skill in the RELATED_TO graph, up to `hops` away.
 * `RELATED_TO` is undirected in spirit (React relates to JavaScript exactly
 * as much as JavaScript relates to React), so the pattern below has no
 * arrowheads and matches edges stored in either direction.
 *
 * `hops` is spliced into the pattern string rather than passed as a
 * parameter because Cypher does not allow parameterising the bounds of a
 * variable-length relationship (`*1..N`) — only literal integers are valid
 * there. It's clamped to a small range below so it's never attacker-controlled
 * data landing unsanitised in the query.
 */
async function getSkillNeighborhood(skillName, hops = 2) {
  const session = getSession('READ');
  const h = Math.min(Math.max(parseInt(hops, 10) || 2, 1), 3);
  try {
    const result = await session.executeRead((tx) =>
      tx.run(
        `MATCH (s:Skill {name: $skillName})
         MATCH path = (s)-[:RELATED_TO*1..${h}]-(other:Skill)
         WITH DISTINCT other, min(length(path)) AS distance
         OPTIONAL MATCH (other)<-[:HAS_SKILL]-(d:Developer)
         WITH other, distance, count(DISTINCT d) AS developerCount
         RETURN other.name AS skill, other.category AS category, distance, developerCount
         ORDER BY distance ASC, developerCount DESC`,
        { skillName }
      )
    );
    return recordsToObjects(result.records);
  } finally {
    await session.close();
  }
}

module.exports = { listSkills, getSkillNeighborhood };
