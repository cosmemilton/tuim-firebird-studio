'use strict';

const typeNames = new Map([[0,'Tabela'], [1,'View'], [2,'Trigger'], [3,'Coluna calculada'], [4,'Restrição CHECK'],
  [5,'Procedure'], [6,'Expressão de índice'], [7,'Exceção'], [8,'Usuário'], [9,'Coluna'], [10,'Índice'],
  [14,'Sequência'], [15,'Função'], [17,'Collation']]);

// Some engines record SELECT on a view as a relation grant (0). The catalog
// predicate still has to match the exact object kind, including RDB$VIEW_BLR.
const navigable = new Map([
  [0, { kind:'table', types:'0', privilege:'S' }],
  [1, { kind:'view', types:'0,1', privilege:'S' }],
  [5, { kind:'procedure', types:'5', privilege:'X' }],
  [15, { kind:'function', types:'15', privilege:'X' }],
]);

// The scalar expression is embedded in the catalog query. Only fixed SQL
// identifiers enter it. A missing object or grant returns NULL, never a link.
function allowedName(kindQuery, code, candidate) {
  const { kind, types, privilege } = navigable.get(code);
  const { name, from } = kindQuery(kind);
  return `(SELECT ${name}${from} AND ${name} = ${candidate}
    AND (RDB$OWNER_NAME = CURRENT_USER OR EXISTS (
      SELECT 1 FROM RDB$USER_PRIVILEGES g
      WHERE g.RDB$RELATION_NAME = ${candidate} AND g.RDB$OBJECT_TYPE IN (${types})
        AND g.RDB$PRIVILEGE IN ('${privilege}', 'A') AND g.RDB$FIELD_NAME IS NULL
        AND ((g.RDB$USER_TYPE = 8 AND g.RDB$USER IN (CURRENT_USER, 'PUBLIC'))
          OR (g.RDB$USER_TYPE = 13 AND CURRENT_ROLE <> 'NONE' AND g.RDB$USER = CURRENT_ROLE)))))`;
}

async function addRelations(query, object, detail, kindQuery) {
  const type = { table:0, view:1, procedure:5 }[object.kind];
  const checks = Array.from(navigable.keys(), code =>
    `WHEN ${code} THEN ${allowedName(kindQuery, code, 'd.obj_name')}`);
  const dependencies = await query(`
    SELECT d.incoming, d.obj_type, d.obj_name, d.col_name,
      CASE d.obj_type ${checks.join('\n')} ELSE NULL END
    FROM (
      SELECT 0 AS incoming, RDB$DEPENDED_ON_TYPE AS obj_type, RDB$DEPENDED_ON_NAME AS obj_name, RDB$FIELD_NAME AS col_name
        FROM RDB$DEPENDENCIES WHERE RDB$DEPENDENT_NAME = ? AND RDB$DEPENDENT_TYPE = ? AND RDB$PACKAGE_NAME IS NULL
      UNION ALL
      SELECT 1, RDB$DEPENDENT_TYPE, RDB$DEPENDENT_NAME, RDB$FIELD_NAME
        FROM RDB$DEPENDENCIES WHERE RDB$DEPENDED_ON_NAME = ? AND RDB$DEPENDED_ON_TYPE = ? AND RDB$PACKAGE_NAME IS NULL
    ) d WHERE d.obj_type NOT IN (18,19) ORDER BY 1,3,2,4`, [object.name,type,object.name,type]);
  const rows = [], targets = [];
  function append(incoming, code, name, column, allowed) {
    rows.push([incoming ? 'Usado por' : 'Depende de', typeNames.get(code) ?? 'Tipo ' + code, name, column]);
    const kind = navigable.get(code)?.kind;
    targets.push(kind && allowed?.trimEnd() === name ? { kind, name } : null);
  }
  for (const [incoming, code, name, column, allowed] of dependencies.rows) {
    append(Number(incoming) === 1, Number(code), name.trimEnd(), column?.trimEnd() ?? null, allowed);
  }
  if (object.kind === 'table') {
    const keys = await query(
      'SELECT c.RDB$CONSTRAINT_NAME,c.RDB$RELATION_NAME,f.RDB$FIELD_NAME,p.RDB$RELATION_NAME,k.RDB$FIELD_NAME, ' +
      allowedName(kindQuery, 0, 'c.RDB$RELATION_NAME') + ', ' + allowedName(kindQuery, 0, 'p.RDB$RELATION_NAME') +
      ' FROM RDB$REF_CONSTRAINTS r JOIN RDB$RELATION_CONSTRAINTS c ON c.RDB$CONSTRAINT_NAME=r.RDB$CONSTRAINT_NAME ' +
      'JOIN RDB$RELATION_CONSTRAINTS p ON p.RDB$CONSTRAINT_NAME=r.RDB$CONST_NAME_UQ ' +
      'JOIN RDB$INDEX_SEGMENTS f ON f.RDB$INDEX_NAME=c.RDB$INDEX_NAME ' +
      'JOIN RDB$INDEX_SEGMENTS k ON k.RDB$INDEX_NAME=p.RDB$INDEX_NAME AND k.RDB$FIELD_POSITION=f.RDB$FIELD_POSITION ' +
      'WHERE c.RDB$RELATION_NAME=? OR p.RDB$RELATION_NAME=? ORDER BY 1,f.RDB$FIELD_POSITION', [object.name,object.name]);
    const links = new Map();
    for (const row of keys.rows) {
      const [constraint, child, fk, parent, pk, allowedChild, allowedParent] = row.map(value => value?.trimEnd());
      for (const incoming of [false,true]) {
        if ((incoming ? parent : child) !== object.name) continue;
        const table = incoming ? child : parent;
        const key = (incoming ? 'in:' : 'out:') + constraint;
        const link = links.get(key) ?? { constraint, table, incoming, fields:[] };
        link.fields.push({ local: incoming ? pk : fk, remote: incoming ? fk : pk });
        links.set(key,link);
        append(incoming, 0, table, fk + ' → ' + pk, incoming ? allowedChild : allowedParent);
      }
    }
    // Never query on a partial composite key.
    if (!keys.truncated) detail.relations = Array.from(links.values());
    dependencies.truncated ||= keys.truncated;
  }
  const ddl = detail.sections.findIndex(s => s.key === 'ddl');
  detail.sections.splice(ddl < 0 ? detail.sections.length : ddl, 0, {
    key:'dependencies', label:'Dependências', targets,
    grid:{ columns:['Vínculo','Tipo','Objeto','Coluna'], rows, truncated:dependencies.truncated },
  });
}
module.exports = { addRelations };
