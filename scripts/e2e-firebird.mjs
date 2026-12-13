import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { fork, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, connect } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const stage = realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const testRoot = path.join(stage, '.test-data');
mkdirSync(testRoot, { recursive: true });
const work = realpathSync(testRoot);
const source = process.env.E2E_FB3_RUNTIME || 'C:/Program Files/Firebird/Firebird_3_0';
const root = mkdtempSync(path.join(work, 'fb3-fixture-'));
const passwd = randomBytes(24).toString('hex');
const env = { ...process.env, FIREBIRD: root, FIREBIRD_LOCK: process.env.E2E_FB3_TEST_LOCK ? realpathSync(process.env.E2E_FB3_TEST_LOCK) : root, FIREBIRD_TMP: root, ISC_USER: 'SYSDBA' };
delete env.ISC_PASSWORD;
const database = path.join(root, 'probe.fdb');
const secondDatabase = path.join(root, 'laboratorio.fdb');
const security = path.join(root, 'security3.fdb');
const alias = 'console_probe';
const secondAlias = 'console_lab';
const streamFixture = process.argv[2] === 'metadata-stream' ? await import('../e2e/support/metadata-stream-native.mjs') : null;
const streamLarge = streamFixture && process.env.E2E_METADATA_GIGA === '1';
const schemaFixture = process.argv[2] === 'schema' || (process.argv[2] === 'e2e' && process.env.E2E_COLUMNS === '1');
const viewFixture = process.argv[2] === 'view' || (process.argv[2] === 'e2e' && process.env.E2E_VIEW === '1');
const procedureFixture = process.argv[2] === 'procedure' || (process.argv[2] === 'e2e' && process.env.E2E_PROCEDURE === '1');
const viewReader = {username:'VIEW_READER',password:randomBytes(24).toString('hex'),role:'CONSULTA'};
const editableLab = viewFixture || schemaFixture || procedureFixture || ['e2e', 'mutation', 'preview'].includes(process.argv[2]);
const role = 'CONSULTA';
const user = 'PROBE_USER';
const observer = process.argv[2] === 'monitor'
  ? { username: 'MONITOR_TEST', password: randomBytes(24).toString('hex'), role: '' } : null;
let server;
let stopped;
function isql(args, sql, context) {
  const p = spawnSync(path.join(root, 'isql.exe'), ['-bail', '-q', ...args], {
    env: context, input: sql, cwd: root, windowsHide: true, encoding: 'utf8', timeout: streamLarge ? 180000 : 15000
  });
  if (p.status !== 0 || p.error) {
    if (observer) throw new Error('Falha ao preparar os bancos descartáveis do monitor.');
    throw new Error('isql: ' + [p.error?.message, p.stderr, p.stdout].join(' ').replaceAll(passwd, '***').replaceAll(viewReader.password,'***'));
  }
  return p.stdout;
}
try {
  for (const name of readdirSync(source).filter(n => n.endsWith('.dll') || n === 'firebird.exe' || n === 'isql.exe' || n === 'firebird.msg' || n === 'icudt52l.dat')) {
    copyFileSync(path.join(source, name), path.join(root, name));
  }
  mkdirSync(path.join(root, 'plugins'));
  for (const name of ['engine12.dll', 'srp.dll']) {
    copyFileSync(path.join(source, 'plugins', name), path.join(root, 'plugins', name));
  }
  cpSync(path.join(source, 'intl'), path.join(root, 'intl'), { recursive: true });
  copyFileSync(path.join(source, 'security3.fdb.empty'), security);
  const pick = createServer();
  pick.listen(0, '127.0.0.1');
  await once(pick, 'listening');
  const port = pick.address().port;
  await new Promise(resolve => pick.close(resolve));
  writeFileSync(path.join(root, 'firebird.conf'), [
    'RemoteBindAddress = 127.0.0.1', 'RemoteServicePort = ' + port,
    'SecurityDatabase = ' + security, 'DatabaseAccess = Restrict ' + root,
    'IpcName = FBProbe' + process.pid, 'AuthServer = Srp', 'AuthClient = Srp',
    'UserManager = Srp', 'Providers = Remote,Engine12', ''
  ].join('\n'));
  const restoreDatabase = path.join(root, 'metadata-roundtrip.fdb');
  writeFileSync(path.join(root, 'databases.conf'), 'security.db = ' + security + '\n' + alias + ' = ' + database + '\n' + secondAlias + ' = ' + secondDatabase + '\n' +
    (process.argv[2] === 'metadata' ? 'console_restore = ' + restoreDatabase + '\n' : ''));
  for (const [file, customer] of [[database,'Comércio São José'],[secondDatabase,'Pesquisa Açucena']]) {
    const ddl = [
      "CREATE DATABASE '" + file + "' USER 'SYSDBA' DEFAULT CHARACTER SET UTF8;",
      ...(file === database ? ["CREATE USER " + user + " PASSWORD '" + passwd + "';"] : []),
      ...(file === database && viewFixture ? ["CREATE USER " + viewReader.username + " PASSWORD '" + viewReader.password + "';"] : []),
      ...(file === database && observer ? ["CREATE USER " + observer.username + " PASSWORD '" + observer.password + "';"] : []),
      'CREATE ROLE ' + role + ';', 'GRANT ' + role + ' TO ' + user + ';',
      ...(viewFixture ? ['GRANT '+role+' TO '+viewReader.username+';'] : []),
      ...(file === secondDatabase && editableLab ? [
        'GRANT CREATE TABLE TO USER ' + user + ';',
        'GRANT CREATE VIEW TO USER ' + user + ';',
        'GRANT CREATE PROCEDURE TO USER ' + user + ';',
        ...(schemaFixture || procedureFixture ? ['GRANT CREATE DOMAIN TO USER '+user+';'] : []),
        ...(schemaFixture ? ['GRANT CREATE SEQUENCE TO USER '+user+';'] : []),
      ] : []),
      'CREATE DOMAIN D_NOME AS VARCHAR(70);',
      'CREATE TABLE CLIENTES (ID INTEGER PRIMARY KEY, NOME D_NOME NOT NULL);',
      'CREATE TABLE PEDIDOS (ID INTEGER PRIMARY KEY, CLIENTE_ID INTEGER REFERENCES CLIENTES(ID));',
      'CREATE TABLE PRODUTOS (ID INTEGER PRIMARY KEY, NOME VARCHAR(45));',
      ...(['e2e','plan'].includes(process.argv[2]) ? [
        'CREATE VIEW V_ITENS (ID, PEDIDO) AS SELECT c.ID,p.ID FROM CLIENTES c JOIN PEDIDOS p ON c.ID=p.CLIENTE_ID;',
        'GRANT SELECT ON V_ITENS TO ' + role + ';',
        'CREATE VIEW V_FALHA (VALOR) AS SELECT 1 / (ID - 1) FROM CLIENTES;',
        'GRANT SELECT ON V_FALHA TO ' + role + ';',
      ] : []),
      ...(process.argv[2] === 'plan' ? [
        'CREATE TABLE SEM_ACESSO (ID INTEGER);',
        'CREATE VIEW "Visão" (ID) AS SELECT ID FROM CLIENTES;',
        'GRANT SELECT ON "Visão" TO ' + role + ';',
      ] : []),
      ...(['e2e','plan'].includes(process.argv[2]) ? [
        file === database
          ? 'CREATE TABLE LAB_COMPARACAO (CHAVE INTEGER, DESCRICAO VARCHAR(20), MARCA INTEGER, SO_COMERCIAL INTEGER);'
          : 'CREATE TABLE LAB_COMPARACAO (CHAVE INTEGER, DESCRICAO VARCHAR(35), MARCA TIMESTAMP, SO_LABORATORIO INTEGER);',
        'GRANT SELECT ON LAB_COMPARACAO TO ' + role + ';',
        'CREATE TABLE TESTE_EXPORTACAO (CHAVE_A INTEGER NOT NULL, CHAVE_B INTEGER NOT NULL, ROTULO VARCHAR(70), OBS VARCHAR(70),',
        '  CONSTRAINT PK_TESTE_EXPORTACAO PRIMARY KEY (CHAVE_A, CHAVE_B));',
        'GRANT SELECT ON TESTE_EXPORTACAO TO ' + role + ';',
      ] : []),
      ...(process.argv[2] === 'catalog' ? [
        'CREATE TABLE "Cadastro auxiliar" ("Nome completo" VARCHAR(40), ' +
          Array.from({length: 52}, (_, i) => 'CAMPO_BUSCA_' + String(i).padStart(2, '0') + ' INTEGER').join(', ') + ');',
        'CREATE TABLE ALHEIA (ID INTEGER);', 'CREATE TABLE "Edição" (ID BIGINT, "Rótulo" VARCHAR(60), TEXTO BLOB SUB_TYPE TEXT);',
        'GRANT SELECT ON "Edição" TO ' + role + ';', 'COMMIT;', 'INSERT INTO "Edição" VALUES (9007199254740993,\'João\',NULL);',
      ] : []),
      'CREATE INDEX IDX_CLIENTES_NOME ON CLIENTES(NOME);',
      ...(process.argv[2] === 'metadata' ? [
        'CREATE DOMAIN D_VALOR AS NUMERIC(11,2) DEFAULT 1.25 NOT NULL CHECK (VALUE > 0);',
        'CREATE TABLE "Itens de ""Teste""" (ID BIGINT GENERATED BY DEFAULT AS IDENTITY, VALOR D_VALOR, CLIENTE INTEGER,',
        "  CODIGO VARCHAR(20) DEFAULT 'ação' NOT NULL COLLATE UNICODE_CI, TOTAL COMPUTED BY (VALOR * 2),",
        '  CONSTRAINT PK_ITENS PRIMARY KEY (ID), CONSTRAINT UQ_ITENS UNIQUE (CLIENTE, CODIGO),',
        '  CONSTRAINT FK_ITENS FOREIGN KEY (CLIENTE) REFERENCES CLIENTES(ID) ON UPDATE CASCADE ON DELETE SET NULL,',
        '  CONSTRAINT CK_ITENS CHECK (CLIENTE > 0));',
        'CREATE DESCENDING INDEX IDX_UPPER ON "Itens de ""Teste""" COMPUTED BY (UPPER(CODIGO));',
        "CREATE EXCEPTION E_QUOTE 'Item d''hoje';",
        "COMMENT ON TABLE CLIENTES IS 'Descrição do cliente';",
        "COMMENT ON COLUMN CLIENTES.ID IS 'Identificador';",
        'CREATE SEQUENCE SEQ_TESTE START WITH 21 INCREMENT BY 2;',
        'CREATE GLOBAL TEMPORARY TABLE IMPORTACAO (ID INTEGER, NOMES VARCHAR(10)[2:4]) ON COMMIT PRESERVE ROWS;',
        'SET TERM ^ ;',
        'CREATE TRIGGER DDL_TESTE INACTIVE AFTER CREATE TABLE OR DROP VIEW POSITION 5 AS BEGIN END^',
        'CREATE TRIGGER TR_MULTI FOR PEDIDOS INACTIVE BEFORE UPDATE OR INSERT POSITION 2 AS BEGIN END^',
        'SET TERM ; ^',
        'SET TERM !! ;',
        'CREATE PROCEDURE P_DEFAULT (N INTEGER = 7) RETURNS (R D_VALOR) AS BEGIN /* ^ ' + ' explicação'.repeat(700) + ' FIM_DO_COMENTARIO */ R = N; SUSPEND; END!!',
        'SET TERM ; !!',
      ] : []),
      'CREATE VIEW V_CLIENTES AS SELECT ID,NOME FROM CLIENTES;',
      ...(file === database && ['catalog', 'e2e'].includes(process.argv[2]) ? [
        'CREATE VIEW V_INTERNA AS SELECT ID FROM CLIENTES;',
      ] : []),
      'CREATE SEQUENCE SEQ_CLIENTE;', "CREATE EXCEPTION E_CADASTRO 'Cadastro indisponível';",
      'SET TERM ^ ;',
      'CREATE PROCEDURE P_CONSULTA RETURNS (TOTAL INTEGER) AS BEGIN SELECT COUNT(*) FROM CLIENTES INTO :TOTAL; SUSPEND; END^',
      ...(process.argv[2] === 'catalog' ? ['CREATE PROCEDURE P_EXTENSA AS BEGIN /*' + ' explicação'.repeat(700) + ' FIM_DO_COMENTARIO */ END^'] : []),
      'CREATE FUNCTION F_SOMA (A INTEGER, B INTEGER) RETURNS INTEGER AS BEGIN RETURN A + B; END^',
      'CREATE TRIGGER TR_CLIENTE FOR CLIENTES ACTIVE BEFORE INSERT POSITION 0 AS BEGIN IF (NEW.ID IS NULL) THEN NEW.ID = NEXT VALUE FOR SEQ_CLIENTE; END^',
      'SET TERM ; ^', 'COMMIT;',
      "INSERT INTO CLIENTES (ID,NOME) VALUES (1,'" + customer + "');",
      ...(['e2e','plan'].includes(process.argv[2]) ? Array.from({ length: 53 }, (_, index) => {
        // The two key components repeat individually. Only the complete pair identifies a row.
        const pair = (1 + Math.floor(index / 7)) + ', ' + (1 + index % 7);
        const label = "Lote " + String(index + 1).padStart(2, '0') + " d''Ávila; \"café\"";
        return "INSERT INTO TESTE_EXPORTACAO VALUES (" + pair + ", '" + label + "', " + (index % 2 ? "'OK'" : 'NULL') + ');';
      }) : []),
      "INSERT INTO PRODUTOS VALUES (1,'Café torrado');", 'INSERT INTO PEDIDOS VALUES (1,1);',
      ...['CLIENTES','PRODUTOS','PEDIDOS','V_CLIENTES'].map(table => 'GRANT SELECT ON ' + table + ' TO ' + role + ';'),
      'GRANT EXECUTE ON PROCEDURE P_CONSULTA TO ' + role + ';', 'GRANT EXECUTE ON FUNCTION F_SOMA TO ' + role + ';', 'COMMIT;',
      ...(process.argv[2] === 'plan' ? [
        'SET TERM ^ ;',
        'CREATE TRIGGER TR_OBSERVADOR ACTIVE ON TRANSACTION START AS DECLARE V INTEGER; BEGIN SELECT FIRST 1 ID FROM PRODUTOS INTO :V; END^',
        'SET TERM ; ^', 'COMMIT;',
      ] : []),
      'QUIT;'
    ];
    if (streamFixture && file === database) ddl.splice(ddl.length-1,0,streamFixture.metadataStreamFixture,
      ...(streamLarge ? [streamFixture.metadataStreamLargeFixture] : []));
    isql(['-charset','UTF8'], ddl.join('\n'), env);
  }
  // On Firebird 3, -p supplies a nonempty endpoint that bypasses RemoteBindAddress.
  // Use the loopback address and the random port together from this fixture's firebird.conf.
  server = spawn(path.join(root, 'firebird.exe'), ['-a'], { env, cwd: root, windowsHide: true, stdio: 'ignore' });
  stopped = once(server, 'exit');
  let listening = false;
  for (let i=0; i<60 && server.exitCode === null; i++) {
    listening = await new Promise(resolve => {
      const socket = connect(port, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', () => resolve(false));
    });
    if (listening) break;
    await delay(100);
  }
  if (!listening) throw new Error('Instância de teste não iniciou na porta privada: ' + server.exitCode);
  const bindings = spawnSync(path.join(process.env.SystemRoot, 'System32', 'netstat.exe'), ['-ano'], {
    windowsHide: true, encoding: 'utf8', timeout: 5000,
  });
  const sockets = (bindings.stdout ?? '').split(/\r?\n/).map(line => line.trim().split(/\s+/))
    .filter(fields => fields[0] === 'TCP' && fields.at(-1) === String(server.pid) && fields[1]?.endsWith(':' + port));
  if (bindings.status !== 0 || !sockets.length || sockets.some(fields => fields[1] !== '127.0.0.1:' + port)) {
    throw new Error('Não foi possível confirmar o endereço local do Firebird de teste.');
  }
  const output = isql(['-role', role, '-charset', 'WIN1252', '127.0.0.1/' + port + ':' + alias],
    'SELECT CURRENT_USER, CURRENT_ROLE FROM RDB$DATABASE;\nQUIT;\n', { ...env, ISC_USER: user, ISC_PASSWORD: passwd });
  if (!output.includes(user) || !output.includes(role)) throw new Error('Falha na verificação do usuário e Role da instância isolada.');
  console.log('Firebird 3 isolado validado com usuário, Role e WIN1252.');
  if (editableLab) {
    isql(['-role', role, '-charset', 'UTF8', '127.0.0.1/' + port + ':' + secondAlias], [
      'CREATE TABLE TESTE_EDICAO (ID INTEGER PRIMARY KEY, NOME VARCHAR(30));',
      ...(procedureFixture ? [
        'CREATE DOMAIN D_ROTULO AS VARCHAR(30);',
        'COMMIT;',
        'SET TERM ^ ;',
        'CREATE PROCEDURE SP_ATUALIZA_MOVIMENTO (P_DOCUMENTO VARCHAR(20) CHARACTER SET WIN1252)',
        'RETURNS (REGISTROS INTEGER) AS',
        '  DECLARE VARIABLE V_CONTADOR INTEGER;',
        'BEGIN REGISTROS = 1; SUSPEND; END^',
        'CREATE PROCEDURE P_EDITAR (QTD INTEGER = 3) RETURNS (TOTAL INTEGER) AS',
        '  /* BEGIN no comentário não inicia o corpo. */',
        '  DECLARE VARIABLE N INTEGER;',
        'BEGIN',
        '  N = QTD;',
        '  IF (N IS NOT NULL) THEN',
        '  BEGIN',
        '    TOTAL = N + 1;',
        '    SUSPEND;',
        '  END',
        'END^',
        'CREATE PROCEDURE P_USA_EDITAR RETURNS (RESPOSTA INTEGER) AS',
        'BEGIN',
        '  FOR SELECT TOTAL FROM P_EDITAR(1) INTO :RESPOSTA DO SUSPEND;',
        'END^',
        "CREATE PROCEDURE P_DOMINIO (T D_ROTULO = '', TIPO TYPE OF D_ROTULO = 'café d''hoje',",
        '  DECOL TYPE OF COLUMN TESTE_EDICAO.NOME = NULL) RETURNS (ECO D_ROTULO) AS',
        "  DECLARE VARIABLE TXT VARCHAR(20) = 'BEGIN; END';",
        '  DECLARE VARIABLE V TYPE OF COLUMN TESTE_EDICAO.NOME;',
        'BEGIN',
        '  V = COALESCE(T, TIPO, DECOL, TXT);',
        '  ECO = V;',
        '  SUSPEND;',
        'END^',
        'CREATE PROCEDURE P_CURSOR AS',
        '  DECLARE C CURSOR FOR (SELECT ID FROM TESTE_EDICAO);',
        'BEGIN OPEN C; CLOSE C; END^',
        'CREATE PROCEDURE P_INTERNA RETURNS (VALOR INTEGER) AS',
        '  DECLARE FUNCTION DOBRO (N INTEGER) RETURNS INTEGER AS',
        '  BEGIN RETURN N * 2; END',
        'BEGIN VALOR = DOBRO(2); SUSPEND; END^',
        'SET TERM ; ^',
        'COMMIT;',
        'GRANT EXECUTE ON PROCEDURE P_EDITAR TO ROLE CONSULTA;',
        'GRANT EXECUTE ON PROCEDURE SP_ATUALIZA_MOVIMENTO TO ROLE CONSULTA;',
        'GRANT SELECT ON TESTE_EDICAO TO PROCEDURE SP_ATUALIZA_MOVIMENTO;',
        'COMMIT;',
      ] : []),
      ...(viewFixture ? [
        'CREATE VIEW V_EDITAR (CODIGO,ROTULO) AS SELECT ID,NOME FROM TESTE_EDICAO;',
        'CREATE VIEW V_DEPENDENTE (CODIGO,ROTULO) AS SELECT CODIGO,ROTULO FROM V_EDITAR;',
        'CREATE VIEW V_EDITAR_VALIDADA (CODIGO,ROTULO) AS SELECT ID,NOME FROM TESTE_EDICAO WHERE ID>0 WITH CHECK OPTION;',
        'GRANT SELECT ON V_EDITAR TO ROLE CONSULTA;',
        "INSERT INTO TESTE_EDICAO (ID,NOME) VALUES (1,'Primeiro');",
        "INSERT INTO TESTE_EDICAO (ID,NOME) VALUES (2,'Segundo');",
      ] : []),
      ...(schemaFixture ? [
        "CREATE DOMAIN DM_TEXTO AS VARCHAR(20) DEFAULT 'geral';",
        "CREATE TABLE ITENS (COD INTEGER, NOME VARCHAR(20), PRECO NUMERIC(12,4), APELIDO DM_TEXTO DEFAULT 'local');",
        'CREATE SEQUENCE SEQ_LIVRE;', 'COMMIT;', 'INSERT INTO ITENS (COD) VALUES (10);',
        ...Array.from({length:24},(_,i)=>'CREATE TABLE ITEM_'+String(i+1).padStart(2,'0')+' ('+
          Array.from({length:100},(_,j)=>'CAMPO_'+String(j+1).padStart(3,'0')+' DM_TEXTO').join(', ')+');'),
      ] : []),
      ...(process.argv[2] === 'mutation' ? [
        'CREATE TABLE TESTE_COMPOSTA (COD BIGINT, ITEM INTEGER, TEXTO VARCHAR(800),',
        ' VALOR DECIMAL(14,2), TOTAL COMPUTED BY (VALOR * 2), CONSTRAINT PK_COMPOSTA PRIMARY KEY (COD,ITEM));',
        'CREATE INDEX IDX_MUT ON TESTE_COMPOSTA (VALOR);',
        'CREATE INDEX IDX_MUT_2 ON TESTE_COMPOSTA (ITEM);',
        'CREATE TABLE TESTE_DEFAULTS (ID INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,',
        ' VALOR INTEGER DEFAULT 9, TEXTO BLOB SUB_TYPE TEXT);',
        'SET TERM ^ ;',
        'CREATE TRIGGER TR_MUT FOR TESTE_COMPOSTA ACTIVE BEFORE INSERT POSITION 0 AS BEGIN END^',
        'CREATE TRIGGER TR_MUT2 FOR TESTE_COMPOSTA ACTIVE BEFORE UPDATE POSITION 1 AS BEGIN END^',
        'SET TERM ; ^',
      ] : []),
      'COMMIT;', 'QUIT;'
    ].join('\n'), { ...env, ISC_USER: user, ISC_PASSWORD: passwd });
  }
  if (process.argv[2] === 'procedure') {
    const { checkNativeProcedures, procedureCatalog } = await import('../e2e/support/procedure-native-check.mjs');
    const readCatalog = () => isql(['-role', role, '-charset', 'UTF8', '127.0.0.1/' + port + ':' + secondAlias],
      procedureCatalog, { ...env, ISC_USER: user, ISC_PASSWORD: passwd });
    await checkNativeProcedures({host:'127.0.0.1',port,database:secondAlias,role,charset:'UTF8',
      username:user,password:passwd,libraryPath:path.join(root,'fbclient.dll')}, readCatalog);
  }
  if (process.argv[2] === 'view') {
    const { checkNativeView } = await import('../e2e/support/view-native-check.mjs');
    const opts={host:'127.0.0.1',port,database:secondAlias,role,charset:'UTF8',username:user,password:passwd,libraryPath:path.join(root,'fbclient.dll')};
    await checkNativeView(opts,{...opts,...viewReader});
  }
  if (process.argv[2] === 'schema') {
    const { checkNativeSchema } = await import('../e2e/support/schema-native-check.mjs');
    await checkNativeSchema({ host:'127.0.0.1', port, database:secondAlias, role, charset:'UTF8',
      username:user, password:passwd, libraryPath:path.join(root, 'fbclient.dll') });
  }
  if (observer) {
    const { checkNativeMonitor } = await import('../e2e/support/monitor-native-check.mjs');
    await checkNativeMonitor({ host: '127.0.0.1', port, database: alias, role, charset: 'WIN1252',
      username: user, password: passwd, libraryPath: path.join(root, 'fbclient.dll') }, secondAlias, observer);
  }
  if (process.argv[2] === 'plan') {
    const { checkNativePlan } = await import('../e2e/support/plan-native-check.mjs');
    await checkNativePlan({ host:'127.0.0.1', port, database:alias, role, charset:'WIN1252',
      username:user, password:passwd, libraryPath:path.join(root, 'fbclient.dll') }, secondAlias);
  }
  if (process.argv[2] === 'mutation') {
    const { checkNativeMutation } = await import('../e2e/support/mutation-native-check.mjs');
    await checkNativeMutation({ host: '127.0.0.1', port, database: secondAlias, role, charset: 'WIN1252', username: user, password: passwd, libraryPath: path.join(root, 'fbclient.dll') });
  }
  if (process.argv[2] === 'catalog') {
    const { checkNativeCatalog } = await import('../e2e/support/catalog-native-check.mjs');
    await checkNativeCatalog({ host: '127.0.0.1', port, database: alias, role, charset: 'WIN1252', username: user, password: passwd, libraryPath: path.join(root, 'fbclient.dll') }, secondAlias);
  }
  if (process.argv[2] === 'metadata') {
    const { checkNativeMetadata } = await import('../e2e/support/metadata-native-check.mjs');
    await checkNativeMetadata({ host: '127.0.0.1', port, database: alias, role, charset: 'WIN1252', username: user, password: passwd, libraryPath: path.join(root, 'fbclient.dll') },
      script => {
        if (existsSync(restoreDatabase) || path.dirname(restoreDatabase) !== root) throw new Error('Destino de teste inválido.');
        isql(['-charset','UTF8'], "CREATE DATABASE '" + restoreDatabase.replaceAll("'", "''") + "' USER 'SYSDBA' DEFAULT CHARACTER SET UTF8;\n" +
          script + '\nQUIT;\n', env);
        // Re-extraction alone can miss a lossy conversion (e.g. the scale of an
        // inferred computed expression). Compare the actual column descriptors.
        function descriptors(file) {
          const output = isql(['-charset', 'UTF8', file], [
            'SET LIST ON;',
            'SELECT r.RDB$RELATION_NAME, r.RDB$FIELD_NAME, f.RDB$FIELD_TYPE, f.RDB$FIELD_SUB_TYPE,',
            ' f.RDB$FIELD_SCALE, f.RDB$FIELD_PRECISION, f.RDB$FIELD_LENGTH, f.RDB$CHARACTER_SET_ID,',
            ' r.RDB$COLLATION_ID, r.RDB$IDENTITY_TYPE, r.RDB$NULL_FLAG, f.RDB$NULL_FLAG',
            ' FROM RDB$RELATION_FIELDS r JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME = r.RDB$FIELD_SOURCE',
            " WHERE r.RDB$RELATION_NAME IN ('CLIENTES', 'PEDIDOS', 'IMPORTACAO', 'V_CLIENTES', 'Itens de \"Teste\"')",
            ' ORDER BY r.RDB$RELATION_NAME, r.RDB$FIELD_POSITION;',
            'QUIT;'
          ].join('\n'), env);
          return output.split(/\r?\n/).filter(line => line.startsWith('RDB$')).map(line => line.trimEnd());
        }
        const original = descriptors(database);
        assert.ok(original.length > 100);
        assert.deepEqual(descriptors(restoreDatabase), original);
      });
  }
  if (streamFixture) {
    await streamFixture.verifyNativeMetadataStream({host:'127.0.0.1',port,database:alias,role,charset:'WIN1252',
      username:user,password:passwd,libraryPath:path.join(root,'fbclient.dll')}, script => {
      const roundtrip = path.join(root, 'metadata-stream-test.fdb');
      if (existsSync(roundtrip) || path.dirname(roundtrip) !== root) throw new Error('Destino não descartável.');
      const output = isql(['-charset','UTF8'], [
        "CREATE DATABASE '" + roundtrip + "' USER 'SYSDBA' DEFAULT CHARACTER SET UTF8;",
        "CREATE TABLE EXPORT_NATIVO (ID BIGINT, N NUMERIC(18,4), DESCRICAO VARCHAR(1200), TEXTO BLOB SUB_TYPE TEXT, BIN BLOB SUB_TYPE 0, RAW CHAR(3) CHARACTER SET OCTETS, OK BOOLEAN);",
        script, "SET LIST ON;", "SELECT ID, CHAR_LENGTH(DESCRICAO) AS LEN, CAST(TEXTO AS VARCHAR(60)) AS TXT,",
        "CASE WHEN CAST(BIN AS VARCHAR(3) CHARACTER SET OCTETS)=x'00faff' AND RAW=x'01e3ff' THEN 1 ELSE 0 END AS BIN_OK",
        "FROM EXPORT_NATIVO WHERE OK;", "QUIT;",
      ].join('\n'),env);
      assert.match(output,/LEN\s+1000/);
      assert.match(output,/TXT\s+Ação d'hoje/);
      assert.match(output,/BIN_OK\s+1/);
    },streamLarge);
  }
  if (process.argv[2] === 'native') {
    const base = { host: '127.0.0.1', port, database: alias, role, charset: 'WIN1252', username: user, password: passwd, libraryPath: path.join(root, 'fbclient.dll') };
    for (const [name, change, expected] of [['perfil', {}, 0], ['padrão', { libraryPath: null }, 0], ['senha incorreta', { password: randomBytes(16).toString('hex') }, 11], ['charset inválido', { charset: 'INEXISTENTE' }, 14]]) {
      const worker = fork(path.join(stage, 'scripts/firebird-probe.cjs'), { cwd: stage, windowsHide: true, execArgv: [], silent: true });
      const result = once(worker, 'exit');
      const timer = setTimeout(() => worker.kill(), 13000);
      worker.send({ ...base, ...change });
      const [status] = await result;
      clearTimeout(timer);
      console.log('Teste com ' + name + ': ' + status);
      if (status !== expected) throw new Error('Resultado inesperado no teste ' + name);
    }
  }
  const fixture = { E2E_FB_PROBE_PORT: String(port), E2E_FB_PROBE_DB: alias, E2E_FB_PROBE_USER: user,
    E2E_FB_PROBE_PASSWORD: passwd, E2E_FB_PROBE_ROLE: role, E2E_FB_SECOND_DB: secondAlias, E2E_FB_PROBE_LIBRARY: path.join(root,'fbclient.dll') };
  if (process.argv[2] === 'preview') {
    const { startPreview } = await import('../e2e/support/start-preview.mjs');
    await startPreview(stage, fixture);
  }
  if (process.argv[2] === 'e2e') {
    const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    const qa = spawn(process.execPath, [npmCli, 'run', 'test:e2e', ...process.argv.slice(3)], {
      cwd: stage, env: { ...process.env,...fixture }, stdio: 'inherit', windowsHide: true
    });
    const [code] = await once(qa, 'exit');
    if (code !== 0) process.exitCode = code || 1;
  }
} finally {
  if (server && server.exitCode === null && server.signalCode === null) { server.kill(); await stopped; }
  if (existsSync(root) && realpathSync(root) === root && path.dirname(root) === work && path.basename(root).startsWith('fb3-fixture-')) {
    rmSync(root, { recursive: true, maxRetries: 4, retryDelay: 200 });
  }
}
