const { MongoClient } = NpmModuleMongodb;

Tinytest.add('npm-mongo-legacy - accepts a standard connection string', function (test) {
  const client = new MongoClient('mongodb://127.0.0.1:27017/database');
  test.equal(client.options.hosts[0].toString(), '127.0.0.1:27017');
  test.equal(NpmModuleMongodbVersion, '6.22.0');
});

Tinytest.addAsync('npm-mongo-legacy - requires a standard connection string', async function (test) {
  const url = 'mongodb+srv://cluster.example.invalid/database';
  const expected = /requires a standard mongodb:\/\/ connection string/;

  test.throws(() => new MongoClient(url), expected);
  await test.throwsAsync(() => MongoClient.connect(url), expected);
});
