# CodeCollab

A developer collaboration network: who knows what, who has worked with whom, and how a team should be staffed for a new project — backed by **CognoDB**, an openCypher graph database.

> Built for the Wexa AI take-home assignment. See `GUIDE.md` for a line-by-line code walkthrough written for interview prep.

---

## 1. The use case

CodeCollab models a small engineering org as a graph:

- **Developers** who **HAS_SKILL**s (with a proficiency level)
- **Developers** who **WORKED_ON** **Projects** (with a role)
- **Projects** that **REQUIRES_SKILL**s
- **Developers** who **COLLABORATED_WITH** each other (derived from having shared a project)
- **Skills** that are **RELATED_TO** other skills (e.g. React ↔ JavaScript, Docker ↔ Kubernetes)

On top of that data, the app answers three real questions a team lead would actually ask:

1. **"What should this developer learn next?"** — based on what people in their extended collaboration network (not just direct collaborators) already know.
2. **"How many degrees of separation are there between two developers?"** — useful for "who can introduce me to X" style questions.
3. **"Who should staff this new project?"** — rank individuals by skill coverage, and if no one person covers everything, find the best complementary pair.

### Why a graph database?

The interesting parts of this problem are **relationships between relationships**, not rows:

- **Skill recommendation is inherently multi-hop.** "Skills known by people who worked with people I worked with" is a 2-hop traversal that has to fan out, deduplicate, and aggregate at each hop. In SQL this means self-joining a `collaborations` bridge table twice (or more, if you want to go further than 2 hops) and the query gets uglier and slower with every extra hop. In Cypher it's `(me)-[:COLLABORATED_WITH*1..2]-(peer)` — the hop count is just a number.
- **"Degrees of separation" is a textbook case SQL cannot express cleanly.** Finding the shortest chain of collaborations between two arbitrary developers needs an unbounded-depth search with no known depth in advance. SQL's answer is a recursive CTE that keeps joining a table to itself until it stops finding new rows — it works, but it's slow, hard to read, and gives you no native way to materialize the actual chain of people. `shortestPath()` is a primitive the graph engine runs natively as a bidirectional BFS.
- **The skill graph (RELATED_TO) makes recommendations relationship-aware.** Ranking a recommended skill higher because it's conceptually close to a skill the developer *already* has is a graph-of-a-graph query — traverse the collaboration graph to find candidate skills, then traverse the skill graph to score them. That's a natural double-traversal in Cypher; in SQL it's two more joins on two more tables.
- **The data is genuinely graph-shaped, not just "has foreign keys."** A relational schema *can* store this (skills table, projects table, a handful of join tables) — but every one of the three queries above would need to walk an unknown number of join-table hops, which is exactly the case relational engines are not optimized for and graph engines are.

---

## 2. Data model

```mermaid
graph LR
  D1((Developer)) -- HAS_SKILL --> S1((Skill))
  D1 -- WORKED_ON --> P1((Project))
  P1 -- REQUIRES_SKILL --> S1
  D1 -- COLLABORATED_WITH --> D2((Developer))
  S1 -- RELATED_TO --> S2((Skill))
```

| Node | Key properties |
|---|---|
| `Developer` | `id` (unique), `name`, `email`, `bio`, `yearsExperience`, `avatarColor` |
| `Skill` | `name` (unique), `category` |
| `Project` | `id` (unique), `name`, `description`, `domain`, `status` |

| Relationship | Direction | Properties | Notes |
|---|---|---|---|
| `(:Developer)-[:HAS_SKILL]->(:Skill)` | directed | `level` (1–5) | |
| `(:Developer)-[:WORKED_ON]->(:Project)` | directed | `role` | |
| `(:Project)-[:REQUIRES_SKILL]->(:Skill)` | directed | — | |
| `(:Skill)-[:RELATED_TO]->(:Skill)` | stored one-way, **queried undirected** | `strength` (1–5) | React relates to JavaScript exactly as much as JavaScript relates to React — storing it once and matching without an arrowhead avoids maintaining two mirrored edges |
| `(:Developer)-[:COLLABORATED_WITH]->(:Developer)` | stored one-way (`d1.id < d2.id`), **queried undirected** | `projectCount` | **Derived**, not hand-entered: computed once at seed time from developers who share a `WORKED_ON` project, so there's a single source of truth (`WORKED_ON`) instead of two data sets that could drift out of sync |

---

## 3. Setting up CognoDB Cloud

1. Go to **[console.cognodb.com/signup](https://console.cognodb.com/signup)** and create a free account (no credit card required).
2. From the console, **create a free (c0) instance** and pick a region. It provisions in under a minute.
3. Copy the connection URI (`bolt+s://<instance-id>.databases.cognodb.cloud`) and the generated password for user `cognodb` — **the password is shown exactly once**, so save it immediately.

---

## 4. Running the app locally

**Prerequisites:** Node.js 18+, a CognoDB instance (above).

```bash
git clone <this-repo-url>
cd codecollab-cognodb
npm install

cp .env.example .env
# then edit .env and paste in:
#   COGNODB_URI=bolt+s://<instance-id>.databases.cognodb.cloud
#   COGNODB_USER=cognodb
#   COGNODB_PASSWORD=<the password you saved>

npm run seed     # wipes the DB and loads the sample dataset (16 developers, 24 skills, 9 projects)
npm start        # starts the server on http://localhost:4000
```

Open **http://localhost:4000** — the Express server serves both the API (`/api/*`) and the static frontend (`/public`) from a single process, so there's nothing else to run.

Re-running `npm run seed` is safe at any time — every write uses `MERGE` on a uniqueness constraint, so it's idempotent.

---

## 5. Project structure

```
src/
  config/db.js              # single Neo4j driver instance + session helper
  server.js                 # Express app: routes, static file serving, startup/shutdown
  routes/                   # thin route -> controller wiring, one file per resource
  controllers/               # HTTP layer: parse req, call a service, shape the response
  services/                  # ALL Cypher lives here — one file per concern
    developer.service.js
    project.service.js
    skill.service.js
    graph.service.js         # the assignment's core queries (see below)
  middleware/errorHandler.js # turns thrown errors into the right HTTP status
  utils/
    neo4jMappers.js          # converts driver types (Integer, Node) into plain JSON
    asyncHandler.js          # removes try/catch boilerplate from controllers
scripts/
  seedData.js                # the sample dataset, as plain JS objects/arrays
  seed.js                    # loads seedData.js into CognoDB with idempotent MERGE writes
public/
  index.html / styles.css / app.js   # framework-free single-page frontend
```

---

## 6. The main queries, explained

All four live in `src/services/graph.service.js` (plus one supporting query in `skill.service.js`). Every query is parameterized through the official Neo4j driver — nothing is string-concatenated into a Cypher string.

### a) Multi-hop skill recommendation (2+ hops)

```cypher
MATCH (me:Developer {id: $devId})
MATCH (me)-[:COLLABORATED_WITH*1..2]-(peer:Developer)
WHERE peer <> me
MATCH (peer)-[:HAS_SKILL]->(s:Skill)
WHERE NOT (me)-[:HAS_SKILL]->(s)
WITH me, s, count(DISTINCT peer) AS recommenders
OPTIONAL MATCH (me)-[:HAS_SKILL]->(mine:Skill)-[:RELATED_TO]-(s)
WITH s, recommenders, count(DISTINCT mine) AS relatedToMySkills
RETURN s.name AS skill, s.category AS category, recommenders, relatedToMySkills
ORDER BY recommenders DESC, relatedToMySkills DESC
LIMIT 8
```
Walks 1–2 hops out through `COLLABORATED_WITH`, collects skills those peers have that `me` doesn't, then cross-references the skill graph (`RELATED_TO`) to boost skills close to what `me` already knows.

### b) Shortest collaboration path (the SQL-unfriendly one)

```cypher
MATCH (a:Developer {id: $fromId}), (b:Developer {id: $toId})
MATCH p = shortestPath((a)-[:COLLABORATED_WITH*..8]-(b))
RETURN [n IN nodes(p) | {id: n.id, name: n.name}] AS path, length(p) AS degrees
```
Native bidirectional BFS with an unknown-in-advance number of hops, returning the actual chain of people, not just a boolean or a count.

### c) Team builder (skill-coverage ranking + set-cover pairing)

Ranks developers by how many of a project's required skills they have (`src/services/graph.service.js:teamBuilder`), then — since "smallest set of items covering a target set" has no clean declarative form in either Cypher or SQL — does the final pairing step in a few lines of plain JS over the small candidate list the graph query already narrowed down.

### d) Skill neighborhood

```cypher
MATCH (s:Skill {name: $skillName})
MATCH path = (s)-[:RELATED_TO*1..2]-(other:Skill)
WITH DISTINCT other, min(length(path)) AS distance
...
```
Powers the "Skill Map" explorer page — everything within 2 hops of a given skill in the `RELATED_TO` graph.

---

## 7. Deployment

The app is a single Node process (Express serves the API and the static frontend together), so it deploys as one service to any Node host (Render, Railway, Fly.io, etc.):

1. Push this repo to GitHub.
2. Create a new web service pointing at it, with build command `npm install` and start command `npm start`.
3. Set the three environment variables (`COGNODB_URI`, `COGNODB_USER`, `COGNODB_PASSWORD`) in the host's dashboard.
4. Run `npm run seed` once (locally, pointed at the same CognoDB instance, or via the host's one-off job runner) to populate data.

**Demo link:** https://codecollab-cognodb.onrender.com
**Screen recording:** https://drive.google.com/file/d/1FcOLVHxn83RsGPcTDxsXMvbrknhyw4Tn/view?usp=drive_link

---

## 8. Screenshots

### Developers

![Developers](Screenshorts/DeveloperSS.png)

### Projects

![Projects](Screenshorts/Projects.png)

### Path Finder

![Path Finder](Screenshorts/pathFinder.png)

## 9. Error handling

If CognoDB is unreachable, the server still boots (so `/api/health` is always reachable to diagnose the problem), and every database-touching request returns a `503` with a clear message instead of a stack trace or a hang. The frontend surfaces this as a "Database unreachable" indicator in the sidebar and an inline error state on any page that tried to load data.
