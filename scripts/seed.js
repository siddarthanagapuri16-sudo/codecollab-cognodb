/**
 * Wipes the target CognoDB database and reloads it with the sample dataset
 * in scripts/seedData.js.
 *
 * Run with: npm run seed
 *
 * Design notes:
 *  - Every write uses MERGE (not CREATE), keyed on a uniqueness constraint,
 *    so re-running this script is idempotent — you can run it as many times
 *    as you like without creating duplicates.
 *  - Each step uses UNWIND to send one Cypher statement per batch of rows
 *    instead of one round-trip per row. For ~100 entities this barely
 *    matters, but it's the pattern you'd want at real scale.
 *  - COLLABORATED_WITH is NOT hand-authored in seedData.js — it's *derived*
 *    at seed time from developers who share a project. That's a deliberate
 *    modeling choice: rather than keep two sources of truth in sync, we
 *    compute the derived relationship once from the ground-truth data
 *    (WORKED_ON) and store it, because re-deriving it on every read would
 *    be wasteful for a relationship we query constantly (recommendations,
 *    shortest path).
 */
require('dotenv').config();
const { getSession, closeDriver } = require('../src/config/db');
const { skills, developers, projects, skillRelations } = require('./seedData');

async function run() {
  const session = getSession('WRITE');
  try {
    console.log('1/8  Clearing existing data...');
    await session.executeWrite((tx) => tx.run('MATCH (n) DETACH DELETE n'));

    console.log('2/8  Creating uniqueness constraints...');
    await session.executeWrite((tx) =>
      tx.run('CREATE CONSTRAINT dev_id IF NOT EXISTS FOR (d:Developer) REQUIRE d.id IS UNIQUE')
    );
    await session.executeWrite((tx) =>
      tx.run('CREATE CONSTRAINT skill_name IF NOT EXISTS FOR (s:Skill) REQUIRE s.name IS UNIQUE')
    );
    await session.executeWrite((tx) =>
      tx.run('CREATE CONSTRAINT project_id IF NOT EXISTS FOR (p:Project) REQUIRE p.id IS UNIQUE')
    );

    console.log(`3/8  Loading ${skills.length} Skill nodes...`);
    await session.executeWrite((tx) =>
      tx.run(
        `UNWIND $skills AS skill
         MERGE (s:Skill {name: skill.name})
         SET s.category = skill.category`,
        { skills }
      )
    );

    console.log(`4/8  Loading ${developers.length} Developer nodes + HAS_SKILL edges...`);
    await session.executeWrite((tx) =>
      tx.run(
        `UNWIND $developers AS dev
         MERGE (d:Developer {id: dev.id})
         SET d.name = dev.name, d.email = dev.email, d.bio = dev.bio,
             d.yearsExperience = dev.yearsExperience, d.avatarColor = dev.avatarColor`,
        { developers }
      )
    );
    await session.executeWrite((tx) =>
      tx.run(
        `UNWIND $developers AS dev
         UNWIND dev.skills AS sk
         MATCH (d:Developer {id: dev.id}), (s:Skill {name: sk.name})
         MERGE (d)-[r:HAS_SKILL]->(s)
         SET r.level = sk.level`,
        { developers }
      )
    );

    console.log(`5/8  Loading ${projects.length} Project nodes + REQUIRES_SKILL edges...`);
    await session.executeWrite((tx) =>
      tx.run(
        `UNWIND $projects AS proj
         MERGE (p:Project {id: proj.id})
         SET p.name = proj.name, p.description = proj.description,
             p.domain = proj.domain, p.status = proj.status`,
        { projects }
      )
    );
    await session.executeWrite((tx) =>
      tx.run(
        `UNWIND $projects AS proj
         UNWIND proj.requiredSkills AS skillName
         MATCH (p:Project {id: proj.id}), (s:Skill {name: skillName})
         MERGE (p)-[:REQUIRES_SKILL]->(s)`,
        { projects }
      )
    );

    console.log('6/8  Linking developers to projects (WORKED_ON)...');
    await session.executeWrite((tx) =>
      tx.run(
        `UNWIND $projects AS proj
         UNWIND proj.team AS member
         MATCH (d:Developer {id: member.devId}), (p:Project {id: proj.id})
         MERGE (d)-[w:WORKED_ON]->(p)
         SET w.role = member.role`,
        { projects }
      )
    );

    console.log(`7/8  Building the skill graph (${skillRelations.length} RELATED_TO edges)...`);
    await session.executeWrite((tx) =>
      tx.run(
        `UNWIND $relations AS rel
         MATCH (a:Skill {name: rel[0]}), (b:Skill {name: rel[1]})
         MERGE (a)-[r:RELATED_TO]->(b)
         SET r.strength = rel[2]`,
        { relations: skillRelations }
      )
    );

    console.log('8/8  Deriving COLLABORATED_WITH from shared WORKED_ON projects...');
    await session.executeWrite((tx) =>
      tx.run(
        `MATCH (d1:Developer)-[:WORKED_ON]->(p:Project)<-[:WORKED_ON]-(d2:Developer)
         WHERE d1.id < d2.id
         WITH d1, d2, count(DISTINCT p) AS sharedProjects
         MERGE (d1)-[c:COLLABORATED_WITH]->(d2)
         SET c.projectCount = sharedProjects`
      )
    );

    const summary = await session.executeRead((tx) =>
      tx.run(
        `MATCH (n) WITH count(n) AS nodes
         MATCH ()-[r]->() RETURN nodes, count(r) AS relationships`
      )
    );
    const row = summary.records[0];
    console.log(`\nDone. ${row.get('nodes')} nodes, ${row.get('relationships')} relationships created.`);
  } finally {
    await session.close();
    await closeDriver();
  }
}

run().catch((err) => {
  console.error('\nSeeding failed:', err.message);
  console.error('Check that COGNODB_URI / COGNODB_USER / COGNODB_PASSWORD in your .env are correct and the instance is running.');
  process.exit(1);
});
