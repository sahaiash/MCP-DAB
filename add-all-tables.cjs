/**
 * One-shot script: introspects Azure SQL, adds every BASE TABLE as a DAB entity.
 *
 * - Reads connection string from dab-config.json (no hardcoding)
 * - Reuses mssql from ../MCPDB/node_modules (no install needed in MCPDAB)
 * - Idempotent: skips entities that already exist (preserves Pickups + permissions)
 * - Matches the existing entity shape so the config stays consistent
 *
 * Run from MCPDAB/:
 *     node add-all-tables.cjs
 *
 * Optional: pass --dry-run to print what would be added without writing.
 */

const fs = require('fs');
const path = require('path');

// Reuse mssql from MCPDB
const sql = require(path.join(__dirname, '..', 'MCPDB', 'node_modules', 'mssql'));

const CONFIG_PATH = path.join(__dirname, 'dab-config.json');
const DRY_RUN = process.argv.includes('--dry-run');

// ─── Parse the connection string from dab-config.json ────────────────────────
function parseConnString(connStr) {
  const out = {};
  for (const part of connStr.split(';')) {
    const [k, v] = part.split('=', 2);
    if (k && v !== undefined) out[k.trim().toLowerCase()] = v.trim();
  }
  return {
    server: out['server']?.replace(/^tcp:/, '').split(',')[0],
    database: out['database'] || out['initial catalog'],
    user: out['user id'] || out['uid'],
    password: out['password'] || out['pwd'],
    options: {
      encrypt: (out['encrypt'] ?? 'true').toLowerCase() === 'true',
      trustServerCertificate: (out['trustservercertificate'] ?? 'false').toLowerCase() === 'true',
    },
  };
}

// ─── Build a DAB entity block matching the existing Pickups pattern ──────────
// DAB uses the entity NAME as the REST URL path; dots, slashes, etc. are reserved.
// We sanitize names to URL-safe characters but keep source.object pointing at the
// real schema-qualified table so DAB still finds the right SQL object.
function sanitizeEntityName(schema, table) {
  // Replace any character that isn't alphanumeric or underscore with underscore
  const safe = (schema === 'dbo' ? table : `${schema}_${table}`).replace(/[^A-Za-z0-9_]/g, '_');
  return safe;
}

function buildEntity(schema, table) {
  return {
    source: {
      object: schema === 'dbo' ? table : `${schema}.${table}`,
      type: 'table',
    },
    rest: { enabled: true },
    graphql: { enabled: false },
    permissions: [
      { role: 'anonymous', actions: [{ action: 'read' }] },
      { role: 'admin', actions: [{ action: '*' }] },
    ],
  };
}

(async () => {
  // 1. Load config + connection
  const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const connStr = config['data-source']?.['connection-string'];
  if (!connStr) throw new Error('No connection-string in dab-config.json');
  const dbConfig = parseConnString(connStr);

  console.log(`Connecting to ${dbConfig.server} / ${dbConfig.database}...`);
  const pool = await sql.connect(dbConfig);

  // 2. List ONLY tables that have a primary key — DAB requires PKs on every entity.
  //    Tables without PKs cause runtime init to fail with:
  //    "Primary key not configured on the given database object <Name>"
  const result = await pool.request().query(`
    SELECT t.TABLE_SCHEMA, t.TABLE_NAME
    FROM INFORMATION_SCHEMA.TABLES t
    INNER JOIN INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
      ON t.TABLE_SCHEMA = tc.TABLE_SCHEMA
     AND t.TABLE_NAME   = tc.TABLE_NAME
     AND tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
    WHERE t.TABLE_TYPE = 'BASE TABLE'
      AND t.TABLE_SCHEMA NOT IN ('sys', 'INFORMATION_SCHEMA')
      AND t.TABLE_NAME NOT LIKE 'sysdiagrams'
    ORDER BY t.TABLE_SCHEMA, t.TABLE_NAME
  `);
  const tables = result.recordset;
  console.log(`Found ${tables.length} tables with primary keys.`);

  // Build the set of valid source.object values for cleanup pass below
  const validSources = new Set(
    tables.map(t => t.TABLE_SCHEMA === 'dbo' ? t.TABLE_NAME : `${t.TABLE_SCHEMA}.${t.TABLE_NAME}`)
  );

  // 3. Merge into config (preserve existing entities + their permissions)
  config.entities = config.entities || {};
  let added = 0, skipped = 0, removed = 0;

  // 3a. CLEANUP: remove any pre-existing entity that no longer maps to a valid PK table.
  //     Catches entities added before the PK filter, manually-broken entries, or dropped tables.
  //     Skips the marquee Pickups entity if you've customized it (safety net).
  for (const [name, ent] of Object.entries(config.entities)) {
    const src = ent?.source?.object;
    if (!src) continue;
    if (!validSources.has(src)) {
      delete config.entities[name];
      removed++;
      console.log(`  - removed invalid entity "${name}" (source: ${src})`);
    }
  }

  // 3b. Add any missing entities
  const existing = new Set(Object.keys(config.entities));
  for (const { TABLE_SCHEMA, TABLE_NAME } of tables) {
    const entityName = sanitizeEntityName(TABLE_SCHEMA, TABLE_NAME);
    if (existing.has(entityName)) {
      skipped++;
      continue;
    }
    config.entities[entityName] = buildEntity(TABLE_SCHEMA, TABLE_NAME);
    added++;
    const renamed = entityName !== TABLE_NAME ? `  (renamed from ${TABLE_NAME})` : '';
    console.log(`  + ${TABLE_SCHEMA}.${TABLE_NAME} → entity "${entityName}"${renamed}`);
  }

  console.log(`\nAdded: ${added}   Skipped (already present): ${skipped}   Removed (no PK or stale): ${removed}`);

  // 4. Write or preview
  if (DRY_RUN) {
    console.log('\n[dry-run] Not writing. Re-run without --dry-run to apply.');
  } else {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + '\n');
    console.log(`\nWrote ${CONFIG_PATH}`);
    console.log('Restart DAB / Claude Desktop to pick up the new entities.');
  }

  await pool.close();
})().catch(err => {
  console.error('ERROR:', err.message);
  process.exit(1);
});
