const { getSession, neo4j } = require('../config/db');
const { recordsToObjects } = require('../utils/neo4jMappers');

/**
 * ── MULTI-HOP TRAVERSAL (satisfies the "at least one 2+ hop query" requirement) ──
 *
 * "What skill should I learn next?" — answered by looking at people in my
 * collaboration network (my collaborators, AND my collaborators' collaborators,
 * i.e. 2 hops out) and seeing which skills show up there that I don't have yet.
 * Skills are then boosted if they're conceptually related (RELATED_TO) to
 * something I already know, e.g. a React developer is nudged toward
 * React Native before Django.
 *
 * `hops` is clamped and spliced into the pattern for the same reason as in
 * skill.service.js — Cypher can't parameterise `*1..N` bounds.
 */
async function recommendSkills(devId, { hops = 2, limit = 8 } = {}) {
  const session = getSession('READ');
  const h = Math.min(Math.max(parseInt(hops, 10) || 2, 1), 4);
  try {
    const result = await session.executeRead((tx) =>
      tx.run(
        `MATCH (me:Developer {id: $devId})
         MATCH (me)-[:COLLABORATED_WITH*1..${h}]-(peer:Developer)
         WHERE peer <> me
         MATCH (peer)-[:HAS_SKILL]->(s:Skill)
         WHERE NOT (me)-[:HAS_SKILL]->(s)
         WITH me, s, count(DISTINCT peer) AS recommenders
         OPTIONAL MATCH (me)-[:HAS_SKILL]->(mine:Skill)-[:RELATED_TO]-(s)
         WITH s, recommenders, count(DISTINCT mine) AS relatedToMySkills
         RETURN s.name AS skill, s.category AS category, recommenders, relatedToMySkills
         ORDER BY recommenders DESC, relatedToMySkills DESC, skill ASC
         LIMIT $limit`,
        { devId, limit: neo4j.int(Math.min(Math.max(parseInt(limit, 10) || 8, 1), 25)) }
      )
    );
    return recordsToObjects(result.records);
  } finally {
    await session.close();
  }
}

/**
 * ── VARIABLE-LENGTH SHORTEST PATH (the query a relational DB genuinely struggles with) ──
 *
 * "Degrees of separation" between two developers via COLLABORATED_WITH.
 * In SQL this needs a recursive CTE that self-joins a bridge table over and
 * over, has no idea how deep to go, and gives you no clean way to materialise
 * the actual chain of intermediate people. Here it's `shortestPath()` — a
 * primitive the database engine executes natively with a bidirectional BFS.
 */
async function shortestCollaborationPath(fromId, toId) {
  const session = getSession('READ');
  try {
    const result = await session.executeRead((tx) =>
      tx.run(
        `MATCH (a:Developer {id: $fromId}), (b:Developer {id: $toId})
         MATCH p = shortestPath((a)-[:COLLABORATED_WITH*..8]-(b))
         RETURN [n IN nodes(p) | {id: n.id, name: n.name}] AS path, length(p) AS degrees`,
        { fromId, toId }
      )
    );
    if (result.records.length === 0) return null;
    return recordsToObjects(result.records)[0];
  } finally {
    await session.close();
  }
}

/**
 * ── TEAM BUILDER ──
 *
 * Given a project's required skills, rank individual developers by how many
 * requirements they cover, then search for the best *pair* whose combined
 * skills cover everything. "Smallest set of items covering a target set"
 * (set cover) has no clean declarative form in Cypher OR SQL once you go
 * beyond checking single rows — so we deliberately push that last step into
 * plain JS over a small candidate list fetched from the graph. This is a
 * realistic and common pattern: let the graph database do what it's good at
 * (traversal + aggregation), let application code do small-set combinatorics.
 */
async function teamBuilder(projectId) {
  const session = getSession('READ');
  try {
    const reqResult = await session.executeRead((tx) =>
      tx.run(
        `MATCH (p:Project {id: $projectId})-[:REQUIRES_SKILL]->(s:Skill)
         RETURN p.name AS projectName, collect(s.name) AS required`,
        { projectId }
      )
    );
    if (reqResult.records.length === 0) return null;
    const { projectName, required } = recordsToObjects(reqResult.records)[0];

    const devResult = await session.executeRead((tx) =>
      tx.run(
        `MATCH (d:Developer)-[:HAS_SKILL]->(s:Skill)
         WHERE s.name IN $required
         WITH d, collect(DISTINCT s.name) AS covered
         RETURN d.id AS id, d.name AS name, covered, size(covered) AS matchCount
         ORDER BY matchCount DESC
         LIMIT 20`,
        { required }
      )
    );
    const individuals = recordsToObjects(devResult.records);

    // Best complementary pair: smallest "missing" set after unioning two
    // candidates' covered skills. O(n^2) over at most 20 candidates — trivial.
    let bestPair = null;
    for (let i = 0; i < individuals.length; i += 1) {
      for (let j = i + 1; j < individuals.length; j += 1) {
        const union = new Set([...individuals[i].covered, ...individuals[j].covered]);
        const missing = required.filter((r) => !union.has(r));
        if (!bestPair || missing.length < bestPair.missing.length) {
          bestPair = { a: individuals[i], b: individuals[j], missing, covered: [...union] };
        }
      }
      if (bestPair && bestPair.missing.length === 0) break;
    }

    let pairProjectsTogether = 0;
    if (bestPair) {
      const collabResult = await session.executeRead((tx) =>
        tx.run(
          `MATCH (a:Developer {id: $aId})-[c:COLLABORATED_WITH]-(b:Developer {id: $bId})
           RETURN c.projectCount AS projectsTogether`,
          { aId: bestPair.a.id, bId: bestPair.b.id }
        )
      );
      pairProjectsTogether = collabResult.records.length
        ? recordsToObjects(collabResult.records)[0].projectsTogether
        : 0;
    }

    return { projectName, required, individuals, bestPair, pairProjectsTogether };
  } finally {
    await session.close();
  }
}

module.exports = { recommendSkills, shortestCollaborationPath, teamBuilder };
