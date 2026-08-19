/**
 * The Neo4j JS driver does not return plain JSON. It returns:
 *   - `Integer` objects for whole numbers (because JS numbers can't safely
 *     hold the full range Cypher integers support)
 *   - `Node` / `Relationship` objects with a `.properties` bag, `.labels`/`.type`,
 *     and an internal `.identity`
 *   - `Record` objects (one per result row) with `.keys` and `.get(key)`
 *
 * res.json() can't serialize any of that directly, so every query result
 * passes through this file before it reaches an Express response.
 */
const neo4j = require('neo4j-driver');

/** Recursively converts driver types (Integer, Node, Relationship, arrays, maps) to plain JS. */
function toNativeValue(value) {
  if (value === null || value === undefined) return value;

  if (neo4j.isInt(value)) {
    // Most of our IDs/counts fit safely in a JS number. Fall back to string
    // for anything astronomically large rather than silently losing precision.
    return value.inSafeRange() ? value.toNumber() : value.toString();
  }

  if (Array.isArray(value)) {
    return value.map(toNativeValue);
  }

  // Node or Relationship objects carry a `.properties` bag.
  if (value && typeof value === 'object' && value.properties && (value.labels || value.type)) {
    return nodeOrRelToObject(value);
  }

  if (value instanceof Date) return value.toISOString();

  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      out[key] = toNativeValue(value[key]);
    }
    return out;
  }

  return value;
}

function nodeOrRelToObject(entity) {
  const props = {};
  for (const key of Object.keys(entity.properties)) {
    props[key] = toNativeValue(entity.properties[key]);
  }
  if (entity.labels) props._labels = entity.labels; // Node
  if (entity.type) props._relType = entity.type; // Relationship
  return props;
}

/** One Record -> one plain object keyed by the RETURN aliases. */
function recordToObject(record) {
  const obj = {};
  for (const key of record.keys) {
    obj[key] = toNativeValue(record.get(key));
  }
  return obj;
}

/** Array<Record> -> Array<plain object>. What most service functions return. */
function recordsToObjects(records) {
  return records.map(recordToObject);
}

module.exports = { toNativeValue, recordToObject, recordsToObjects };
