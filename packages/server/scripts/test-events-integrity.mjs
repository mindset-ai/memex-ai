// spec-622 review round 2 (R1, R3) — the ONE definition of "test_events is intact" and of
// "orphan", shared by the maintenance script (scripts/maintain-test-events-partitions.mjs) and
// the ops endpoint (src/services/test-events-partition-state.ts), so the two cannot drift.
// Plain ESM, zero dependencies: the script runs it under bare node, the server imports it
// through test-events-integrity.d.mts.
//
// WHY AN ALLOW-LIST. Round 1 listed things that must be absent (user triggers, rules, objects
// the role owns, defaults calling non-pg_catalog functions). The security re-review found four
// ways round it, each a way for the table's owner to make code run as whoever writes to the
// table — every emission insert, as memex_app, and every maintenance run:
//   • a policy (optionally with FORCE ROW LEVEL SECURITY), whose expressions run per row;
//   • a CHECK constraint added NOT VALID, which runs on every new row;
//   • a default calling a side-effecting pg_catalog function such as query_to_xml(), which a
//     "not in pg_catalog" test cannot see — and Postgres records no pg_depend row for a
//     built-in, so dependencies cannot see it either (measured on pg16);
//   • objects owned by a member of the role rather than the role itself.
// So the shape that may run code — defaults, constraints, expression indexes — is compared
// with EXPECTED, measured from the migrated schema, and everything else that could carry code
// must be absent.
//
// WHAT IS COMPARED, AND HOW IT IS NORMALISED (prod is PG17, local and CI are PG16):
//   • defaults (parent and every child): column → expression, from pg_get_expr. Normalised by
//     normalizeExpr(): lower-case, double quotes, ::casts, parentheses and whitespace removed.
//     The tokens that remain — function names, operators, literals — are what decide what
//     runs, and they deparse identically on both versions; the parts removed are the ones a
//     version may render differently.
//   • parent constraints: the set of `contype:sorted columns[:normalised CHECK body]`, each
//     required VALIDATED. NOT NULL constraints (contype 'n', which PG18 starts recording) are
//     ignored — NOT NULL runs no code.
//   • child constraints: every one inherited (conislocal = false). ATTACH and PARTITION OF give
//     a child exactly two (measured): its primary key, linked to the parent's
//     (conparentid ≠ 0), and the parent's CHECK, by name. A child cannot have an inherited
//     constraint the parent lacks, so the parent's allow-list governs both. One exception,
//     also measured: DETACH … CONCURRENTLY adds a local CHECK that restates the partition
//     bound (`<child>_created_at_check`); it is allowed on a detach-pending child only, and
//     only when it equals pg_get_partition_constraintdef() of that child.
//   • indexes: no parent index may have an expression or a predicate except the ones in
//     EXPECTED.expressionIndexes, compared by name and normalised definition (the part of
//     pg_get_indexdef after USING). Every child index must be attached to a parent index
//     (pg_inherits) — an attached index is a copy of the parent's, so it carries nothing new.
// MUST BE ABSENT: row security or FORCE on the parent or a child, any pg_policy row, any
// non-internal trigger, any rule but _RETURN, any generated column, any child that is not a
// permanent table; any function, procedure, aggregate, operator, type (bar its own tables' row
// types and their arrays), domain or collation owned by test_events_owner; ANY non-relation
// object in test_events_partitions, whoever owns it; any relation there other than a day table
// (test_events_YYYYMMDD) or an index on one.
// ROLE GRAPH: test_events_owner is a member of nothing, memex_app is not a member of it
// (directly or indirectly), and test_events_owner cannot log in.
//
// Findings are short `kind:name` strings built only from identifiers — never SQL text.
//
// CHANGING test_events. A migration that changes a default, a constraint or an expression
// index MUST update EXPECTED in the same change: the pinning tests assert a freshly migrated
// database evaluates clean, so forgetting fails CI rather than silently stopping maintenance.

/**
 * Normalise a deparsed expression so PG16 and PG17 compare equal: lower-case, and strip double
 * quotes, ::type casts, parentheses and whitespace.
 */
export function normalizeExpr(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/"/g, "")
    .replace(/::\s*[a-z_][a-z0-9_.]*(\s+(varying|precision|with\s+time\s+zone|without\s+time\s+zone))*(\s*\[\])*/g, "")
    .replace(/[()\s]/g, "");
}

/** The allowed shape of public.test_events, measured from the migrated schema (pg16, 2026-11-14). */
export const EXPECTED = Object.freeze({
  defaults: Object.freeze({
    id: normalizeExpr("gen_random_uuid()"),
    hidden: normalizeExpr("false"),
    created_at: normalizeExpr("now()"),
    // spec-665 (0220): the ingest-queue marker, and arrival order from ONE named sequence.
    // nextval() on that sequence is the only code this default can run. The sequence's name
    // deparses schema-qualified under the script's pinned search_path (pg_catalog) and bare
    // under the server's, so both spellings — of that one sequence — are allowed.
    summary_pending: normalizeExpr("false"),
    arrival_seq: Object.freeze([
      normalizeExpr("nextval('test_events_arrival_seq'::regclass)"),
      normalizeExpr("nextval('public.test_events_arrival_seq'::regclass)"),
    ]),
  }),
  parentConstraints: Object.freeze(
    [
      "p:created_at,id",
      `c:status:${normalizeExpr("CHECK ((status = ANY (ARRAY['pass'::text, 'fail'::text, 'error'::text])))")}`,
    ].sort(),
  ),
  expressionIndexes: Object.freeze({
    test_events_memex_spec_handle_created_idx: normalizeExpr(
      `btree (memex_id, "substring"(subject_ref, 'specs/([^/]+)/'::text), created_at)`,
    ),
    // spec-665 (0220): the partial queue index — a predicate on a plain boolean column.
    test_events_summary_pending_idx: normalizeExpr(
      "btree (memex_id, arrival_seq) WHERE summary_pending",
    ),
  }),
  partitionSchema: "test_events_partitions",
});

/**
 * The catalogue facts evaluateIntegrity() judges, as one JSON value in column `facts`.
 * $1 = the maintenance role's name, $2 = the parent (regclass text). Every name is
 * schema-qualified, so it reads the same under the script's pinned search_path and the
 * server's default one.
 */
export const INTEGRITY_SQL = `
WITH params AS (
  SELECT $2::pg_catalog.regclass::pg_catalog.oid AS parent,
         (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = $1) AS owner,
         (SELECT n.oid FROM pg_catalog.pg_namespace n WHERE n.nspname = 'test_events_partitions') AS ps
),
rels AS (
  SELECT p.parent AS oid, false AS child, false AS pending FROM params p
  UNION ALL
  SELECT i.inhrelid, true, i.inhdetachpending FROM params p JOIN pg_catalog.pg_inherits i ON i.inhparent = p.parent
),
named AS (
  SELECT r.oid, r.child, r.pending, c.relname::text AS rel, c.relrowsecurity, c.relforcerowsecurity, c.relpersistence
  FROM rels r JOIN pg_catalog.pg_class c ON c.oid = r.oid
)
SELECT pg_catalog.json_build_object(
  'defaults', COALESCE((
    SELECT pg_catalog.json_agg(pg_catalog.json_build_object('rel', n.rel, 'child', n.child,
             'column', a.attname::text, 'expr', pg_catalog.pg_get_expr(d.adbin, d.adrelid)))
    FROM named n
    JOIN pg_catalog.pg_attrdef d ON d.adrelid = n.oid
    JOIN pg_catalog.pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum), '[]'::pg_catalog.json),
  'constraints', COALESCE((
    SELECT pg_catalog.json_agg(pg_catalog.json_build_object('rel', n.rel, 'child', n.child,
             'name', k.conname::text, 'type', k.contype::text, 'validated', k.convalidated,
             'local', k.conislocal, 'linked', k.conparentid <> 0, 'pending', n.pending,
             'partitionConstraint', CASE WHEN n.pending THEN pg_catalog.pg_get_partition_constraintdef(n.oid) END,
             'columns', (SELECT pg_catalog.array_agg(a.attname::text ORDER BY a.attname)
                           FROM pg_catalog.pg_attribute a
                          WHERE a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)),
             'def', pg_catalog.pg_get_constraintdef(k.oid)))
    FROM named n JOIN pg_catalog.pg_constraint k ON k.conrelid = n.oid), '[]'::pg_catalog.json),
  'indexes', COALESCE((
    SELECT pg_catalog.json_agg(pg_catalog.json_build_object('rel', n.rel, 'child', n.child,
             'name', ic.relname::text,
             'expr', x.indexprs IS NOT NULL, 'pred', x.indpred IS NOT NULL,
             'def', pg_catalog.pg_get_indexdef(x.indexrelid),
             'attached', EXISTS (SELECT 1 FROM pg_catalog.pg_inherits ii WHERE ii.inhrelid = x.indexrelid)))
    FROM named n
    JOIN pg_catalog.pg_index x ON x.indrelid = n.oid
    JOIN pg_catalog.pg_class ic ON ic.oid = x.indexrelid), '[]'::pg_catalog.json),
  'rls', COALESCE((
    SELECT pg_catalog.json_agg(n.rel) FROM named n WHERE n.relrowsecurity OR n.relforcerowsecurity), '[]'::pg_catalog.json),
  'policies', COALESCE((
    SELECT pg_catalog.json_agg(n.rel || '.' || pol.polname::text)
    FROM named n JOIN pg_catalog.pg_policy pol ON pol.polrelid = n.oid), '[]'::pg_catalog.json),
  'triggers', COALESCE((
    SELECT pg_catalog.json_agg(n.rel || '.' || t.tgname::text)
    FROM named n JOIN pg_catalog.pg_trigger t ON t.tgrelid = n.oid WHERE NOT t.tgisinternal), '[]'::pg_catalog.json),
  'rules', COALESCE((
    SELECT pg_catalog.json_agg(n.rel || '.' || w.rulename::text)
    FROM named n JOIN pg_catalog.pg_rewrite w ON w.ev_class = n.oid WHERE w.rulename <> '_RETURN'), '[]'::pg_catalog.json),
  'generated', COALESCE((
    SELECT pg_catalog.json_agg(n.rel || '.' || a.attname::text)
    FROM named n JOIN pg_catalog.pg_attribute a ON a.attrelid = n.oid
    WHERE a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated <> ''), '[]'::pg_catalog.json),
  'impermanent', COALESCE((
    SELECT pg_catalog.json_agg(n.rel) FROM named n WHERE n.child AND n.relpersistence <> 'p'), '[]'::pg_catalog.json),
  'ownedObjects', COALESCE((
    SELECT pg_catalog.json_agg(o.f) FROM (
      SELECT CASE p.prokind WHEN 'p' THEN 'procedure:' WHEN 'a' THEN 'aggregate:' ELSE 'function:' END
             || ns.nspname || '.' || p.proname AS f
        FROM params pr JOIN pg_catalog.pg_proc p ON p.proowner = pr.owner
        JOIN pg_catalog.pg_namespace ns ON ns.oid = p.pronamespace
      UNION ALL
      SELECT 'operator:' || ns.nspname || '.' || o.oprname
        FROM params pr JOIN pg_catalog.pg_operator o ON o.oprowner = pr.owner
        JOIN pg_catalog.pg_namespace ns ON ns.oid = o.oprnamespace
      UNION ALL
      SELECT CASE t.typtype WHEN 'd' THEN 'domain:' ELSE 'type:' END || ns.nspname || '.' || t.typname
        FROM params pr JOIN pg_catalog.pg_type t ON t.typowner = pr.owner
        JOIN pg_catalog.pg_namespace ns ON ns.oid = t.typnamespace
       WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class rc WHERE rc.oid = t.typrelid AND rc.relowner = pr.owner)
         AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type et JOIN pg_catalog.pg_class rc ON rc.oid = et.typrelid
                          WHERE et.typarray = t.oid AND rc.relowner = pr.owner)
      UNION ALL
      SELECT 'collation:' || ns.nspname || '.' || co.collname
        FROM params pr JOIN pg_catalog.pg_collation co ON co.collowner = pr.owner
        JOIN pg_catalog.pg_namespace ns ON ns.oid = co.collnamespace
    ) o), '[]'::pg_catalog.json),
  'schemaObjects', COALESCE((
    SELECT pg_catalog.json_agg(o.f) FROM (
      SELECT CASE p.prokind WHEN 'p' THEN 'procedure:' WHEN 'a' THEN 'aggregate:' ELSE 'function:' END
             || 'test_events_partitions.' || p.proname AS f
        FROM params pr JOIN pg_catalog.pg_proc p ON p.pronamespace = pr.ps
      UNION ALL
      SELECT CASE t.typtype WHEN 'd' THEN 'domain:' ELSE 'type:' END || 'test_events_partitions.' || t.typname
        FROM params pr JOIN pg_catalog.pg_type t ON t.typnamespace = pr.ps
       WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class rc WHERE rc.oid = t.typrelid)
         AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type et
                          WHERE et.typarray = t.oid AND et.typrelid <> 0)
      UNION ALL
      SELECT 'operator:test_events_partitions.' || o.oprname
        FROM params pr JOIN pg_catalog.pg_operator o ON o.oprnamespace = pr.ps
      UNION ALL
      SELECT 'collation:test_events_partitions.' || co.collname
        FROM params pr JOIN pg_catalog.pg_collation co ON co.collnamespace = pr.ps
      UNION ALL
      SELECT 'conversion:test_events_partitions.' || cv.conname
        FROM params pr JOIN pg_catalog.pg_conversion cv ON cv.connamespace = pr.ps
      UNION ALL
      SELECT 'opclass:test_events_partitions.' || oc.opcname
        FROM params pr JOIN pg_catalog.pg_opclass oc ON oc.opcnamespace = pr.ps
      UNION ALL
      SELECT 'opfamily:test_events_partitions.' || ofm.opfname
        FROM params pr JOIN pg_catalog.pg_opfamily ofm ON ofm.opfnamespace = pr.ps
      UNION ALL
      SELECT 'statistics:test_events_partitions.' || se.stxname
        FROM params pr JOIN pg_catalog.pg_statistic_ext se ON se.stxnamespace = pr.ps
      UNION ALL
      SELECT 'textsearch:test_events_partitions.' || tc.cfgname
        FROM params pr JOIN pg_catalog.pg_ts_config tc ON tc.cfgnamespace = pr.ps
      UNION ALL
      SELECT 'textsearch:test_events_partitions.' || td.dictname
        FROM params pr JOIN pg_catalog.pg_ts_dict td ON td.dictnamespace = pr.ps
      UNION ALL
      SELECT 'textsearch:test_events_partitions.' || tp.prsname
        FROM params pr JOIN pg_catalog.pg_ts_parser tp ON tp.prsnamespace = pr.ps
      UNION ALL
      SELECT 'textsearch:test_events_partitions.' || tt.tmplname
        FROM params pr JOIN pg_catalog.pg_ts_template tt ON tt.tmplnamespace = pr.ps
    ) o), '[]'::pg_catalog.json),
  'schemaRelations', COALESCE((
    SELECT pg_catalog.json_agg('relation:test_events_partitions.' || c.relname::text)
    FROM params pr JOIN pg_catalog.pg_class c ON c.relnamespace = pr.ps
    WHERE NOT (
      (c.relkind = 'r' AND c.relname ~ '^test_events_[0-9]{8}$')
      OR (c.relkind = 'i' AND EXISTS (
            SELECT 1 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class t ON t.oid = x.indrelid
             WHERE x.indexrelid = c.oid AND t.relnamespace = pr.ps
               AND t.relkind = 'r' AND t.relname ~ '^test_events_[0-9]{8}$'))
    )), '[]'::pg_catalog.json),
  'role', (
    SELECT pg_catalog.json_build_object(
      'exists', pr.owner IS NOT NULL,
      'canLogin', COALESCE((SELECT r.rolcanlogin FROM pg_catalog.pg_roles r WHERE r.oid = pr.owner), false),
      'memberOf', COALESCE((SELECT pg_catalog.json_agg(r.rolname::text ORDER BY r.rolname)
                              FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles r ON r.oid = m.roleid
                             WHERE m.member = pr.owner), '[]'::pg_catalog.json),
      'memexAppMember', COALESCE((
        SELECT pg_catalog.pg_has_role(ma.oid, pr.owner, 'MEMBER')
          FROM pg_catalog.pg_roles ma WHERE ma.rolname = 'memex_app' AND pr.owner IS NOT NULL), false))
    FROM params pr)
)::pg_catalog.text AS facts
`;

const constraintKey = (c) => {
  const cols = (c.columns ?? []).join(",");
  return c.type === "c" ? `c:${cols}:${normalizeExpr(c.def)}` : `${c.type}:${cols}`;
};

/** The definition part of pg_get_indexdef() that names the method and keys: "USING …". */
const indexBody = (def) => {
  const at = String(def ?? "").search(/\sUSING\s/i);
  return normalizeExpr(at >= 0 ? String(def).slice(at + 1).replace(/^USING\s+/i, "") : def);
};

/**
 * Judge the facts INTEGRITY_SQL returned (an object, or its JSON text). Returns
 * `{ clean, findings }`; findings are sorted `kind:name` strings.
 */
export function evaluateIntegrity(input) {
  const facts = typeof input === "string" ? JSON.parse(input) : input;
  const findings = new Set();
  const add = (f) => findings.add(f);

  // ── defaults, parent and every child, against EXPECTED ───────────────────────────────
  const defaultsByRel = new Map();
  for (const d of facts.defaults ?? []) {
    if (!defaultsByRel.has(d.rel)) defaultsByRel.set(d.rel, { child: d.child, cols: new Map() });
    defaultsByRel.get(d.rel).cols.set(d.column, normalizeExpr(d.expr));
  }
  for (const [rel, { cols }] of defaultsByRel) {
    for (const [column, expr] of cols) {
      const allowed = EXPECTED.defaults[column];
      const ok = Array.isArray(allowed) ? allowed.includes(expr) : allowed === expr;
      if (!ok) add(`default:${rel}.${column}`);
    }
  }
  const parentDefaults = [...defaultsByRel.values()].find((v) => v.child === false);
  for (const column of Object.keys(EXPECTED.defaults)) {
    if (!parentDefaults?.cols.has(column)) add(`default-missing:${column}`);
  }

  // ── constraints ───────────────────────────────────────────────────────────────────────
  const parentCons = (facts.constraints ?? []).filter((c) => !c.child && c.type !== "n");
  const parentNames = new Set(parentCons.map((c) => `${c.type}:${c.name}`));
  const parentKeys = parentCons.map(constraintKey).sort();
  for (const c of parentCons) {
    if (!EXPECTED.parentConstraints.includes(constraintKey(c))) add(`constraint:${c.rel}.${c.name}`);
    else if (c.validated !== true) add(`constraint-not-valid:${c.rel}.${c.name}`);
  }
  for (const k of EXPECTED.parentConstraints) {
    if (!parentKeys.includes(k)) add(`constraint-missing:${k.split(":").slice(0, 2).join(":")}`);
  }
  for (const c of (facts.constraints ?? []).filter((x) => x.child && x.type !== "n")) {
    const inherited =
      c.local === false && ((c.type === "p" && c.linked === true) || (c.type === "c" && parentNames.has(`c:${c.name}`)));
    // DETACH … CONCURRENTLY materialises the partition bound as a local CHECK on the child
    // while it is detach-pending (measured): allowed only there, and only if it says exactly
    // what pg_get_partition_constraintdef says — both deparsed in the same session.
    const detachCheck =
      c.type === "c" &&
      c.pending === true &&
      typeof c.partitionConstraint === "string" &&
      normalizeExpr(c.def) === normalizeExpr(`CHECK (${c.partitionConstraint})`);
    if (!inherited && !detachCheck) add(`constraint:${c.rel}.${c.name}`);
  }

  // ── indexes ───────────────────────────────────────────────────────────────────────────
  for (const x of facts.indexes ?? []) {
    if (x.child) {
      if (x.attached !== true) add(`index:${x.rel}.${x.name}`);
      continue;
    }
    if (x.expr || x.pred) {
      const allowed = EXPECTED.expressionIndexes[x.name];
      if (allowed === undefined || allowed !== indexBody(x.def)) add(`index:${x.rel}.${x.name}`);
    }
  }

  // ── must be absent ────────────────────────────────────────────────────────────────────
  for (const rel of facts.rls ?? []) add(`rls:${rel}`);
  for (const p of facts.policies ?? []) add(`policy:${p}`);
  for (const t of facts.triggers ?? []) add(`trigger:${t}`);
  for (const r of facts.rules ?? []) add(`rule:${r}`);
  for (const g of facts.generated ?? []) add(`generated:${g}`);
  for (const rel of facts.impermanent ?? []) add(`unlogged:${rel}`);
  for (const o of facts.ownedObjects ?? []) add(o);
  for (const o of facts.schemaObjects ?? []) add(o);
  for (const r of facts.schemaRelations ?? []) add(r);

  // ── role graph ────────────────────────────────────────────────────────────────────────
  const role = facts.role ?? {};
  if (role.exists !== true) add("role:missing");
  if (role.canLogin === true) add("role:can-login");
  for (const m of role.memberOf ?? []) add(`role:member-of:${m}`);
  if (role.memexAppMember === true) add("role:memex_app-is-member");

  const list = [...findings].sort();
  return { clean: list.length === 0, findings: list };
}

/**
 * Every plain table the maintenance role owns that is not attached to the parent, in ANY
 * schema (R3). 0180/0181 guarantee the role owns nothing else, so each one is a partition
 * someone — an interrupted run, an operator — detached. $1 = role name, $2 = parent.
 */
export const ORPHANS_SQL = `
SELECT n.nspname::pg_catalog.text AS schema, c.relname::pg_catalog.text AS name,
       pg_catalog.pg_total_relation_size(c.oid)::pg_catalog.float8 AS bytes
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind = 'r'
  AND c.relowner = (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = $1)
  AND c.oid <> $2::pg_catalog.regclass
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhrelid = c.oid)
ORDER BY 1, 2
`;

const DAY_MS = 86_400_000;
const DAY_NAME = /^test_events_(\d{4})(\d{2})(\d{2})$/;

/** Midnight UTC of the day a `test_events_YYYYMMDD` name names, or null if it names none. */
export function dayStartFromName(name) {
  const m = DAY_NAME.exec(String(name));
  if (!m) return null;
  const start = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // Date.UTC normalises 20261340 into some other day; a real date round-trips.
  const back = new Date(start).toISOString().slice(0, 10).replace(/-/g, "");
  return back === `${m[1]}${m[2]}${m[3]}` ? start : null;
}

/**
 * Sort ORPHANS_SQL rows (R3):
 *   droppable     — a real day, and that whole day ended at or before `cutoffMs`;
 *   inside_window — a real day still inside the retention window: someone detached it on
 *                   purpose, so it is reported and left, never dropped;
 *   undatable     — any other name.
 */
export function classifyOrphans(rows, cutoffMs) {
  const out = { droppable: [], insideWindow: [], undatable: [] };
  for (const row of rows ?? []) {
    const start = dayStartFromName(row.name);
    if (start === null) out.undatable.push(row);
    else if (start + DAY_MS <= cutoffMs) out.droppable.push(row);
    else out.insideWindow.push(row);
  }
  return out;
}
