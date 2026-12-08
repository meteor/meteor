const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

jest.mock('../fs/files', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  return {
    exists: fs.existsSync, readFile: fs.readFileSync, open: fs.openSync,
    write: fs.writeSync, close: fs.closeSync, rename: fs.renameSync,
    pathJoin: path.join, pathDirname: path.dirname,
  };
});
jest.mock('../utils/utils.js', () => ({}));
jest.mock('../utils/fiber-helpers.js', () => ({}));
jest.mock('../utils/http-helpers.js', () => ({ getUserAgent: () => 'test' }));
jest.mock('../console/console.js', () => ({ Console: { error: jest.fn() } }));
jest.mock('./config.js', () => ({
  getAccountsDomain: () => 'accounts.example',
  getAuthDDPUrl: () => 'https://accounts.example',
  getSessionFilePath: jest.fn(),
}));
jest.mock('../tool-env/isopackets.js', () => ({ loadIsopackage: jest.fn() }));

const auth = require('./auth.js');
const config = require('./config.js');
const isopackets = require('../tool-env/isopackets.js');

test('logout retries pending token IDs until Meteor Accounts acknowledges them', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'meteor-logout-'));
  const sessionFile = path.join(directory, 'session.json');
  config.getSessionFilePath.mockReturnValue(sessionFile);
  const accounts = config.getAccountsDomain();
  const tokenIds = ['previous-id', 'current-id'];
  const session = {
    type: 'meteor-account', session: 'session-id', userId: 'user-id',
    token: 'test-token', tokenId: 'current-id', pendingRevoke: ['previous-id'],
  };
  const otherAccount = { type: 'meteor-account', pendingRevoke: ['other-id'] };
  const readSessions = () => JSON.parse(fs.readFileSync(sessionFile, 'utf8')).sessions;
  const apply = jest.fn()
    .mockImplementationOnce((method, args, done) => done(new Error('offline')))
    .mockImplementationOnce((method, args, done) => done(null, {}));
  isopackets.loadIsopackage.mockResolvedValue({
    DDP: { connect: () => ({ apply, close() {} }) },
  });

  try {
    fs.writeFileSync(sessionFile, JSON.stringify({
      sessions: {
        'other.example': otherAccount,
        [accounts]: session,
        'legacy.example': { type: 'galaxy', pendingRevoke: ['legacy-id'] },
      },
    }));

    await auth.logoutCommand();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenNthCalledWith(1, 'revoke',
      [tokenIds, { session: 'session-id' }], expect.any(Function));
    expect(readSessions()[accounts]).toEqual({
      type: 'meteor-account', session: 'session-id', pendingRevoke: tokenIds,
    });
    expect(readSessions()['legacy.example']).toEqual({ type: 'galaxy' });

    await auth.logoutCommand();
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenNthCalledWith(2, 'revoke',
      [tokenIds, { session: 'session-id' }], expect.any(Function));
    expect(readSessions()[accounts]).toEqual({ type: 'meteor-account', session: 'session-id' });
    expect(readSessions()['other.example']).toEqual(otherAccount);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
