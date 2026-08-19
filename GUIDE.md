# CodeCollab — Code Walkthrough & Interview Prep Guide

This is your study guide, not a deliverable — it won't be graded, but you should be able to answer every question in it about your own submission. Read it top to bottom once, then use section 8 to quiz yourself.

---

## 1. The big picture, in one paragraph

A browser loads `public/index.html`, which loads `public/app.js` — a small hand-written single-page app with no framework. `app.js` renders views into `<div id="content">` and talks to the backend over `fetch('/api/...')`. The backend is an Express app (`src/server.js`) that routes requests through `routes/` → `controllers/` → `services/`. **Every single Cypher query lives in `services/`.** Controllers never touch the database directly; they only call a service function and shape the HTTP response. The services talk to CognoDB through one shared `neo4j-driver` instance (`config/db.js`), opening a new lightweight *session* per request and always closing it in a `finally` block.

If you remember nothing else, remember this chain:
```
route (URL -> controller function)
  -> controller (HTTP concerns: req.params, res.json, status codes)
    -> service (a Cypher query + parameters, via a driver session)
      -> neo4jMappers (converts the driver's Integer/Node types into plain JSON)
```

---

## 2. `src/config/db.js` — the driver

```js
const driver = neo4j.driver(URI, neo4j.auth.basic(USER, PASSWORD || ''), { ... });
```
- **One driver per process**, created once at module load. The driver holds a **connection pool** internally — creating a new driver per request would open a new pool every time, which is expensive and wrong.
- `getSession(mode)` creates a new **session** — sessions are cheap, short-lived, and NOT safe to share across concurrent requests. Every service function does:
  ```js
  const session = getSession('READ');
  try { /* ... */ } finally { await session.close(); }
  ```
  The `finally` matters: if the query throws, we still release the session back so the pool doesn't leak connections.
- `verifyConnectivity()` is used both at server startup (to log a clear warning) and by `/api/health` (so anyone — you, a grader, a monitoring tool — can check DB status without reading server logs).
- **Why READ vs WRITE mode?** `defaultAccessMode` tells the driver (and, if you're on a cluster with read replicas, the routing layer) whether a session's queries are reads or writes, so it can route reads to a replica. Every query in this app except the seed script is `READ`.

**Likely question: "Why not create a new driver in every service file?"**
Because the driver = connection pool. Multiple drivers = multiple pools = wasted connections and slower queries. One driver, many sessions.

---

## 3. `src/utils/neo4jMappers.js` — why it exists at all

The Neo4j driver does **not** hand you JSON. Two gotchas explained:

1. **Cypher integers vs JS numbers.** Cypher's integer type can hold values bigger than JS's safe integer range, so the driver wraps every whole number in an `Integer` object (`{ low, high }`) instead of a plain JS `number`, to avoid silently corrupting large values. `res.json()` would serialize that object as `{"low":5,"high":0}` instead of `5` — completely wrong for the frontend. `toNativeValue()` calls `neo4j.isInt(value)` and converts it to a real JS number with `.toNumber()` (falling back to a string only if the value is outside safe range, which never happens with IDs/counts this small).
2. **Node/Relationship objects.** When a query returns a whole node (e.g. `RETURN d`), the driver gives you a `Node` object with `.properties`, `.labels`, `.identity` — not a plain object. In this codebase I mostly avoid this by **returning specific fields or map projections** (e.g. `RETURN d.id AS id, d.name AS name`) instead of whole nodes, which sidesteps the problem entirely for most queries. The mapper still handles the general case for safety.

**`recordToObject(record)`** turns one `Record` (one result row, accessed via `.get(key)`) into a plain `{key: value}` object using `record.keys` (the RETURN aliases). **`recordsToObjects(records)`** just maps that over the whole result set. This is the *last* thing every service function does before returning.

**Likely question: "What would happen if you skipped this conversion?"**
`JSON.stringify` on an `Integer` produces `{"low":..,"high":..}` — the frontend would show garbage numbers. On a `Node` it'd produce a deeply nested object with internal driver metadata (`identity`, `elementId`) leaking to the client.

---

## 4. `src/utils/asyncHandler.js` and `src/middleware/errorHandler.js`

Express does not catch rejected Promises from `async` route handlers automatically (this is an Express 4 limitation — Express 5 fixes it, but this app targets 4 for broader compatibility). Without `asyncHandler`, a thrown error inside an `async (req, res) => {...}` handler would just leave the request hanging with no response.

```js
function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}
```
Every controller export is wrapped in this. Any error — a bad Cypher query, a network failure, anything — gets forwarded to `next(err)`, which Express routes straight to the **error-handling middleware** (identified by having exactly 4 parameters: `(err, req, res, next)`), registered last in `server.js`.

`errorHandler.js` specifically detects **database-unreachable** errors (`ECONNREFUSED`, `ServiceUnavailable`, etc. — the codes/messages the Neo4j driver throws when it can't reach CognoDB) and returns a clean `503` with a friendly message, instead of leaking a raw stack trace with internal connection details to the client.

**Likely question: "Why not just try/catch in every controller?"**
Works the same, but it's copy-pasted boilerplate in every single controller function. `asyncHandler` is the standard Express pattern to centralize that.

---

## 5. Request flow for one concrete endpoint

Let's trace `GET /api/developers/aisha-khan` end to end:

1. **`server.js`**: `app.use('/api/developers', developersRoutes)` — any request under `/api/developers` is handed to that router.
2. **`routes/developers.routes.js`**: `router.get('/:id', ctrl.getOne)` matches `/aisha-khan` as `req.params.id`.
3. **`controllers/developers.controller.js`**: `getOne` calls `service.getDeveloperById(req.params.id)`, and either returns `404` (if `null` came back) or `res.json(developer)`.
4. **`services/developer.service.js`**: `getDeveloperById` opens a READ session, runs the Cypher below, converts the result, closes the session.

```cypher
MATCH (d:Developer {id: $id})
OPTIONAL MATCH (d)-[hs:HAS_SKILL]->(s:Skill)
WITH d, collect(DISTINCT {name: s.name, category: s.category, level: hs.level}) AS skills
OPTIONAL MATCH (d)-[w:WORKED_ON]->(p:Project)
WITH d, skills, collect(DISTINCT {id: p.id, name: p.name, role: w.role, domain: p.domain}) AS projects
OPTIONAL MATCH (d)-[c:COLLABORATED_WITH]-(other:Developer)
WITH d, skills, projects, collect(DISTINCT {id: other.id, name: other.name, projectsTogether: c.projectCount}) AS collaborators
RETURN d.id AS id, d.name AS name, d.email AS email, d.bio AS bio,
       d.yearsExperience AS yearsExperience, d.avatarColor AS avatarColor,
       skills, projects, collaborators
```

**Walk through this query out loud, because it will come up:**
- `MATCH (d:Developer {id: $id})` anchors on exactly one node (`id` has a uniqueness constraint, so this is an index lookup, not a scan).
- `OPTIONAL MATCH` (not `MATCH`) is used for every fan-out, because a developer might have zero skills / zero projects / zero collaborators — a plain `MATCH` would make the *entire row disappear* if any one of those was empty, which is wrong; we still want the developer's basic info back.
- Each `OPTIONAL MATCH` is followed by a `WITH ... collect(DISTINCT ...) AS ...` that **aggregates the fan-out back down to one row before moving to the next MATCH**. This is the single most important pattern in this codebase: without collecting after each hop, three independent one-to-many fan-outs would multiply together into a cross-product (e.g. 3 skills × 4 projects × 2 collaborators = 24 rows instead of 1).
- `collect(DISTINCT {...})` builds a list of small maps — this is a **map projection**, returned as a plain JS object by the driver (not a `Node`), so it needs no special unwrapping beyond the generic `Integer` handling.
- `WHY collect(DISTINCT ...)` and not just `collect(...)`? Because a chain of `OPTIONAL MATCH`es can otherwise produce duplicate rows for the earlier fan-outs once a later one branches (a side effect of how Cypher evaluates each clause against every row from the previous one) — `DISTINCT` is cheap insurance against that.

5. **`neo4jMappers.js`**: `recordsToObjects(result.records)[0]` — exactly one row expected (the `id` is unique).
6. Back in the controller: `if (!developer) return 404` — this happens when `result.records.length === 0`, i.e. no `Developer` with that `id` exists at all (as opposed to existing-but-empty, which the `OPTIONAL MATCH`es already handle).

---

## 6. The three "hero" queries — deep dive

### a) `recommendSkills` (multi-hop traversal requirement)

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
LIMIT $limit
```

- **`*1..2`** is the variable-length relationship syntax: "1 to 2 hops of `COLLABORATED_WITH`, in either direction." `hops` is clamped (`Math.min(Math.max(..., 1), 4)`) and **string-interpolated**, not parameterized — Cypher only accepts a *literal* integer for the bounds of a variable-length pattern, not a bound parameter. This is a real, well-known limitation of the language, not a design choice. Because it's clamped to a small numeric range before interpolation, it's not an injection risk (nothing string-shaped from the user ever reaches the query text — only a number that's already been validated).
- **`NOT (me)-[:HAS_SKILL]->(s)`** is an **existential subquery pattern used as a boolean filter** — "is there no such relationship." This is standard Cypher; it doesn't require a separate `EXISTS {}` block for this simple case.
- The second half re-traverses from `me` through the **skill graph** (`RELATED_TO`) to see how many of `me`'s existing skills are conceptually adjacent to the candidate skill `s`. This is a **second, independent traversal layered on the result of the first** — this is the part of the query I'd point to if asked "show me where this genuinely needs a graph, not just a join."
- **Ranking**: `recommenders DESC` (how many peers use it) first, `relatedToMySkills DESC` (how close it is to what I know) second.

**Likely question: "Why 1..2 hops and not just 1?"**
Direct collaborators (1 hop) are the obvious source, but going one more hop out (2 hops — "people my collaborators worked with") surfaces skills that are trending in my extended network before they show up right next to me. It's the same intuition as "a friend of a friend" recommendations. I picked 2 as a sensible default; the API accepts `?hops=` up to 4 if you want to widen it.

### b) `shortestCollaborationPath` (the "SQL struggles here" requirement)

```cypher
MATCH (a:Developer {id: $fromId}), (b:Developer {id: $toId})
MATCH p = shortestPath((a)-[:COLLABORATED_WITH*..8]-(b))
RETURN [n IN nodes(p) | {id: n.id, name: n.name}] AS path, length(p) AS degrees
```
- `shortestPath(...)` is a **built-in graph primitive** — the database runs a bidirectional breadth-first search natively. `*..8` bounds it to at most 8 hops (both for performance and because "no path within 8 hops" is effectively "not meaningfully connected" for this dataset).
- `[n IN nodes(p) | {...}]` is a **list comprehension**: `nodes(p)` returns every node along the path in order, and the comprehension projects each one down to just `{id, name}` instead of the whole `Node` object.
- `length(p)` is the number of relationships in the path = degrees of separation.

**Why this is genuinely hard in SQL, if asked to elaborate:** you'd model collaborations as a `collaborations(dev_a_id, dev_b_id)` bridge table and write a **recursive CTE** that starts from `fromId`, joins the table again for each additional hop, and keeps a "visited" set to avoid infinite loops in a cyclic graph — SQL has no built-in cycle detection for this. You also don't know the depth in advance, so you can't just write N joins; the recursive CTE has to be open-ended with a manual depth cap, and reconstructing the actual path (not just "connected: yes/no") means carrying an array of visited IDs through every recursion step. It's doable, but it's the kind of query that ends up as 20+ lines of CTE and runs much slower than a native BFS for anything but a tiny table, because the relational engine cannot use the same index-free adjacency traversal a graph engine uses.

### c) `teamBuilder` (graph query + application logic, deliberately mixed)

Two Cypher queries plus a JS loop:

1. Get the project's required skills (`REQUIRES_SKILL`).
2. Get every developer who has **at least one** of those skills, with the specific ones they cover (`HAS_SKILL`, filtered with `WHERE s.name IN $required`), ranked by `size(covered)`.
3. In JS: loop over pairs of the top ~20 candidates, union their covered-skill sets, and keep the pair with the smallest "missing" set.
4. One more small Cypher query checks whether the best pair has already `COLLABORATED_WITH` each other (a nice-to-have signal — people who've already worked together tend to pair well).

**Likely question: "Why not do the pairing in Cypher too?"**
Because "find the smallest subset of items that covers a target set" is the **set cover problem**, which is NP-hard in general and has no clean declarative expression in *either* Cypher or SQL — you'd need to enumerate combinations either way. Since the candidate list from step 2 is already small (capped at 20), a plain nested loop in JS is O(n²) ≈ 400 comparisons worst case — trivial, readable, and honestly the right tool for this specific sub-problem. This is a realistic pattern: **let the database do traversal and aggregation, let application code do small-set combinatorics** — I wouldn't try to force everything into one giant Cypher query just to say it's "pure graph."

---

## 7. The seed script (`scripts/seed.js`)

- Every write uses **`MERGE`**, not `CREATE`, keyed on a property covered by a **uniqueness constraint** (`d.id`, `s.name`, `p.id`). `MERGE` = "match if it exists, create if it doesn't" — this makes the whole script **idempotent**: running `npm run seed` five times in a row produces the same graph as running it once, instead of five duplicate copies of everything.
- **`UNWIND $rows AS row ... MERGE (...)`** batches many writes into a single Cypher statement/round-trip instead of looping in JS and sending one query per row. At this dataset's size (~100 entities) it barely matters for speed, but it's the correct pattern to know for a real dataset.
- **`COLLABORATED_WITH` is derived, not hand-authored** in `seedData.js`. The last step of the script computes it directly from `WORKED_ON`:
  ```cypher
  MATCH (d1:Developer)-[:WORKED_ON]->(p:Project)<-[:WORKED_ON]-(d2:Developer)
  WHERE d1.id < d2.id
  WITH d1, d2, count(DISTINCT p) AS sharedProjects
  MERGE (d1)-[c:COLLABORATED_WITH]->(d2)
  SET c.projectCount = sharedProjects
  ```
  `WHERE d1.id < d2.id` is a standard trick to avoid creating the same collaboration relationship twice in both directions (once as `d1→d2` and once as `d2→d1`) when self-joining an undirected-in-meaning pattern.

**Likely question: "Why derive `COLLABORATED_WITH` instead of storing it directly in the seed data?"**
Two sources of truth for the same fact (who worked with whom) can drift out of sync. Deriving it once from `WORKED_ON` — the actual ground truth — and storing the derived relationship as a queryable, pre-computed edge is a deliberate tradeoff: cheap to compute once at write time, fast to query constantly afterward (recommendations and path-finding both hit it on every request).

---

## 8. Rapid-fire Q&A (quiz yourself)

**Q: Why CognoDB / a graph database over PostgreSQL here?**
A: Every core feature — skill recommendation, path finding, team building — is fundamentally about *walking relationships an unknown number of hops*, which graph engines execute natively (index-free adjacency) and relational engines have to simulate with recursive joins.

**Q: What's the difference between a Neo4j `session` and the `driver`?**
A: One `driver` per process = one connection pool. A `session` is a lightweight, short-lived handle for one unit of work (typically one request here); you open and close many of them over the driver's lifetime.

**Q: Why `executeRead`/`executeWrite` instead of `session.run()` directly?**
A: `executeRead`/`executeWrite` wrap the query in a **managed transaction** with automatic retries on transient errors (e.g. a momentary leader election in a clustered deployment). `session.run()` runs in an auto-commit transaction with no retry — fine for scripts, not what you want for application request handling.

**Q: Why do IDs use human-readable slugs (`aisha-khan`) instead of auto-generated UUIDs?**
A: Purely for this assignment's readability — URLs like `/developers/aisha-khan` are self-explanatory when a grader is reading through the API or the code. A production system would likely use UUIDs to avoid collisions and decouple the ID from any human-meaningful (and thus changeable) data.

**Q: How do you prevent Cypher injection?**
A: Every value that comes from user/request input goes in as a **query parameter** (`$devId`, `$search`, etc.), never string-concatenated into the query text. The one exception — the hop count in variable-length patterns — is a numeric value that's parsed and clamped to a fixed small range before interpolation, specifically because Cypher doesn't allow parameterizing that one part of the syntax.

**Q: What happens if CognoDB is down when a request comes in?**
A: The Neo4j driver throws (after its internal retry policy — by default up to ~30s of retries on transient/connection errors, which is normal driver behavior against a genuinely unreachable host, not a bug). `asyncHandler` catches it, `errorHandler.js` recognizes it as a connectivity error and returns `503` with a clean message instead of a stack trace. `/api/health` can be polled independently to check DB status without triggering that retry window on a real user-facing route.

**Q: Why is the frontend vanilla JS instead of React?**
A: A conscious scope decision — the assignment's evaluation is about data modeling and query design, and a build step adds moving parts without adding to what's actually being assessed. A hash-based router plus `fetch` and template strings is enough to build a genuinely usable, good-looking UI with loading/empty/error states, and it runs with zero tooling — open `index.html` served by Express and it works.

**Q: Where would this data model break down at scale, or what would you change for production?**
A: A few honest answers: (1) `COLLABORATED_WITH.projectCount` needs a background job or trigger-like mechanism to stay in sync if `WORKED_ON` edges change after the initial seed — right now it's only correct immediately after `npm run seed`. (2) The team-builder's O(n²) pairing loop is fine for 20 candidates but wouldn't scale to thousands without narrowing the candidate set further in Cypher first. (3) I'd add pagination to `/api/developers` and `/api/projects` rather than returning the full list every time.
