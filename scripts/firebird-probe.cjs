'use strict';

// Native Firebird status messages may contain paths, hostnames and user input.
// Only the category leaves this process.
function classifyAttachError(error) {
  const message = String(error?.message ?? '');
  if (/user name and password|username and password|authentication error|authentication failed|password is not correct/i.test(message)) return 11;
  if (/network request|network error|connection refused|failed to establish a connection|connection rejected by remote interface/i.test(message)) return 12;
  if (/character set|charset|lc_ctype/i.test(message)) return 14;
  if (/I\/O error|unavailable database|no permission|access denied|not a valid database|unsupported on-disk structure|alias .*not found/i.test(message)) return 13;
  return 15;
}

async function probe(options, loadDriver = () => require('node-firebird-driver-native'), read) {
  let client;
  try {
    const driver = loadDriver();
    client = driver.createNativeClient(options.libraryPath ?? driver.getDefaultLibraryFilename());
  } catch {
    return 10;
  }

  try {
    // The driver's high-level connect() forces UTF8. Use its native provider and the
    // fbclient parameter builder to attach with the charset actually chosen in the console.
    const parameters = { dpb: 1, user: 28, password: 29, charset: 48, timeout: 57, role: 60, utf8Filename: 77 };
    const status = client.master.getStatusSync();
    try {
      const dpb = client.util.getXpbBuilderSync(status, parameters.dpb, undefined, 0);
      try {
        dpb.insertTagSync(status, parameters.utf8Filename);
        dpb.insertStringSync(status, parameters.user, options.username);
        dpb.insertStringSync(status, parameters.password, options.password);
        dpb.insertStringSync(status, parameters.charset, options.charset);
        if (options.role) dpb.insertStringSync(status, parameters.role, options.role);
        dpb.insertIntSync(status, parameters.timeout, 10);
        const host = options.host.includes(':') ? '[' + options.host + ']' : options.host;
        const uri = 'inet://' + host + ':' + options.port + '/' + options.database;
        const attachment = await client.dispatcher.attachDatabaseAsync(status, uri, dpb.getBufferLengthSync(status), dpb.getBufferSync(status));
        try {
          if (read) await read(client, attachment);
        } finally {
          await attachment.detachAsync(status);
        }
      } finally {
        dpb.disposeSync();
      }
    } finally {
      status.disposeSync();
    }
  } catch (error) {
    return error.workerCode ?? classifyAttachError(error);
  } finally {
    await client.dispose();
  }
  return 0;
}

module.exports = { probe };

// The worker cannot commit without a fresh decision from the parent. If the
// parent goes away, closing this attachment rolls back the uncommitted work.
function requestCommit() {
  return new Promise(resolve => {
    const timer = setTimeout(() => finish(false), 5000);
    function finish(allowed) {
      clearTimeout(timer);
      process.off('message', decide);
      resolve(allowed);
    }
    function decide(message) { finish(message === 'commit'); }
    process.once('message', decide);
    process.send('commit-ready', error => { if (error) finish(false); });
  });
}

if (require.main === module && process.send) {
  const abandon = () => process.exit(15);
  process.once('disconnect', abandon);
  process.once('message', async options => {
    try {
      const read = options.request && (async (client, attachment) => {
        const result = options.request.mode === 'mutation'
          ? await require('./firebird-catalog-mutation.cjs').mutate(client, attachment, options.request, options.charset, requestCommit)
          : options.request.mode === 'schema' && ['procedure-snapshot','procedure-review'].includes(options.request.task)
          ? await require('./firebird-catalog-procedure.cjs').procedureRead(client, attachment, options.request, options.charset,
              require('./firebird-catalog-mutation.cjs').prepareOperations)
          : options.request.mode === 'schema' && ['view-snapshot','view-review'].includes(options.request.task)
          ? await require('./firebird-catalog-view.cjs').viewRead(client, attachment, options.request, options.charset,
              require('./firebird-catalog-mutation.cjs').prepareOperations)
          : options.request.mode === 'schema'
          ? await require('./firebird-catalog-schema.cjs').schemaRead(client, attachment, options.request, options.charset,
              require('./firebird-catalog-mutation.cjs').prepareOperations)
          : await require('./firebird-catalog.cjs').readCatalogRequest(client, attachment, options.request);
        await new Promise((resolve, reject) => process.send(result, error => error ? reject(error) : resolve()));
      });
      process.exitCode = await probe(options, undefined, read);
    }
    catch { process.exitCode = 15; }
    process.off('disconnect', abandon);
    if (process.connected) process.disconnect();
  });
}
