const oldNoDeprecationValue = process.noDeprecation;
let mongodb;
try {
  // Silence deprecation warnings introduced in a patch update to mongodb:
  // https://github.com/meteor/meteor/pull/9942#discussion_r218564879
  process.noDeprecation = true;
  mongodb = Npm.require('mongodb');
} finally {
  process.noDeprecation = oldNoDeprecationValue;
}

class MongoClient extends mongodb.MongoClient {
  constructor(url, options) {
    if (typeof url !== 'string' || !url.startsWith('mongodb://')) {
      throw new mongodb.MongoParseError(
        'npm-mongo-legacy requires a standard mongodb:// connection string'
      );
    }

    super(url, options);
  }
}

const driverExports = Object.getOwnPropertyDescriptors(mongodb);
driverExports.MongoClient.get = () => MongoClient;
NpmModuleMongodb = Object.defineProperties({}, driverExports);
NpmModuleMongodbVersion = Npm.require('mongodb/package.json').version;
