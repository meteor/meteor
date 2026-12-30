import { Email, EmailInternals } from 'meteor/email';
import { smokeEmailTest } from './email_test_helpers';
import { TEST_CASES } from './email_tests_data';

const CUSTOM_TRANSPORT_SETTINGS = {
  email: { service: '1on1', user: 'test', password: 'pwd' },
};

// Create dynamic async tests
TEST_CASES.forEach(({ title, options, testCalls }) => {
  Tinytest.addAsync(`${title}`, async function (test, onComplete) {
    let resolver;
    const promise = new Promise(r => resolver = r);
    smokeEmailTest((stream) => {
      const allPromises = Object.entries(options).map(([key, option]) => {
        const testCall = testCalls[key];
        return Email.sendAsync({ ...option, stream }).then(() => {
          testCall(test, stream);
        });
      });
      Promise.all(allPromises).then(() => resolver()).catch(console.error);
    });
    await promise;
  });
});

// Individual Async tests

Tinytest.addAsync(
  'email - alternate API is used for sending gets data',
  function (test, onComplete) {
    const allPromises = [];
    smokeEmailTest((stream) => {
      Email.customTransport = (options) => {
        test.equal(options.from, 'foo@example.com');
      };
      allPromises.push(
        Email.sendAsync({
          from: 'foo@example.com',
          to: 'bar@example.com',
          text: '*Cool*, man',
          html: '<i>Cool</i>, man',
          stream,
        }).then(() => {
          test.equal(stream.getContentsAsString('utf8'), false);
        })
      );
    });

    smokeEmailTest(function (stream) {
      Meteor.settings.packages = CUSTOM_TRANSPORT_SETTINGS;
      Email.customTransport = (options) => {
        test.equal(options.from, 'foo@example.com');
        test.equal(options.packageSettings?.service, '1on1');
      };

      allPromises.push(
        Email.sendAsync({
          from: 'foo@example.com',
          to: 'bar@example.com',
          text: '*Cool*, man',
          html: '<i>Cool</i>, man',
          stream,
        }).then(() => {
          test.equal(stream.getContentsAsString('utf8'), false);
        })
      );
    });
    Promise.all(allPromises).then(() => {
      Email.customTransport = undefined;
      Meteor.settings.packages = undefined;
      onComplete();
    });
  }
);

Tinytest.addAsync(
  'email - hooks stop the sending',
  function (test, onComplete) {
    // Register hooks
    const hook1 = Email.hookSend((options) => {
      // Test that we get options through
      test.equal(options.from, 'foo@example.com');
      console.log('EXECUTE');
      return true;
    });
    const hook2 = Email.hookSend(() => {
      console.log('STOP');
      return false;
    });
    const hook3 = Email.hookSend(() => {
      console.log('FAIL');
    });
    smokeEmailTest((stream) => {
      Email.sendAsync({
        from: 'foo@example.com',
        to: 'bar@example.com',
        text: '*Cool*, man',
        html: '<i>Cool</i>, man',
        stream,
      }).then(() => {
        test.equal(stream.getContentsAsString('utf8'), false);
        hook1.stop();
        hook2.stop();
        hook3.stop();
        onComplete();
      });
    });
  }
);

// Another tests

Tinytest.add('email - URL string for known hosts', function (test) {
  const oneTransport = EmailTest.knowHostsTransport({
    service: '1und1',
    user: 'test',
    password: 'pwd',
  });
  test.equal(oneTransport.transporter.auth.type, 'LOGIN');
  test.equal(oneTransport.transporter.auth.user, 'test');

  const aolUrlTransport = EmailTest.knowHostsTransport(
    null,
    'AOL://test:pwd@aol.com'
  );
  test.equal(aolUrlTransport.transporter.auth.user, 'test');
  test.equal(aolUrlTransport.transporter.auth.type, 'LOGIN');

  const outlookTransport = EmailTest.knowHostsTransport(
    null,
    'Outlook365://firstname.lastname%40hotmail.com:password@hotmail.com'
  );
  const outlookTransport2 = EmailTest.knowHostsTransport(
    undefined,
    'Outlook365://firstname.lastname@hotmail.com:password@hotmail.com'
  );
  test.equal(
    outlookTransport.transporter.auth.user,
    'firstname.lastname%40hotmail.com'
  );
  test.equal(
    outlookTransport.options.auth.user,
    'firstname.lastname%40hotmail.com'
  );
  test.equal(outlookTransport.transporter.options.service, 'outlook365');
  test.equal(
    outlookTransport2.transporter.auth.user,
    'firstname.lastname%40hotmail.com'
  );
  test.equal(outlookTransport2.transporter.options.service, 'outlook365');

  const hotmailTransport = EmailTest.knowHostsTransport(
    undefined,
    'Hotmail://firstname.lastname@hotmail.com:password@hotmail.com'
  );
  console.dir(hotmailTransport);
  test.equal(hotmailTransport.transporter.options.service, 'hotmail');

  const falseService = CUSTOM_TRANSPORT_SETTINGS.email;
  const errorMsg =
    'Could not recognize e-mail service. See list at https://nodemailer.com/smtp/well-known/ for services that we can configure for you.';
  test.throws(() => EmailTest.knowHostsTransport(falseService), errorMsg);
  test.throws(
    () => EmailTest.knowHostsTransport(null, 'smtp://bbb:bb@bb.com'),
    errorMsg
  );
});

Tinytest.addAsync(
  'email - with custom transport exception',
  async function (test) {
    Meteor.settings.packages = CUSTOM_TRANSPORT_SETTINGS;
    Email.customTransport = (options) => {
      test.equal(options.from, 'foo@example.com');
      test.equal(options.packageSettings?.service, '1on1');
      throw new Meteor.Error('Expected error');
    };
    await Email.sendAsync({
      from: 'foo@example.com',
      to: 'bar@example.com',
    }).catch((err) => {
      test.equal(err.error, 'Expected error');
    });
    Meteor.settings.packages = undefined;
    Email.customTransport = undefined;
  }
);

Tinytest.addAsync(
  '[Async] email - with custom encryption',
  function (test, onComplete) {
    const allPromises = [];
    smokeEmailTest((stream) => {
      Email.customTransport = (options) => {
        test.equal(options.encryptionKeys, ['-----BEGIN PGP PUBLIC KEY BLOCK-----…']);
        test.equal(options.shouldSign, true);
      };
      allPromises.push(
        Email.sendAsync({
          from: 'foo@example.com',
          to: 'bar@example.com',
          text: '*Cool*, man',
          html: '<i>Cool</i>, man',
          encryptionKeys: ['-----BEGIN PGP PUBLIC KEY BLOCK-----…'],
          shouldSign: true
        }).then(() => {
          test.equal(stream.getContentsAsString('utf8'), false);
        })
      );
      Promise.all(allPromises).then(() => onComplete());
    });
  }
);

Tinytest.addAsync(
  'email - with custom transport long time running',
  async function (test) {
    Meteor.settings.packages = CUSTOM_TRANSPORT_SETTINGS;
    Email.customTransport = async (options) => {
      await Meteor._sleepForMs(3000);
      test.equal(options.from, 'foo@example.com');
      test.equal(options.packageSettings?.service, '1on1');
    };
    await Email.sendAsync({
      from: 'foo@example.com',
      to: 'bar@example.com',
    });
    Meteor.settings.packages = undefined;
    Email.customTransport = undefined;
  }
);

Tinytest.addAsync('email - reuse SMTP transport until configuration changes', async test => {
  const nodemailer = EmailInternals.NpmModules.nodemailer.module;
  const createTransport = nodemailer.createTransport;
  const previousUrl = process.env.MAIL_URL;
  const previousPackages = Meteor.settings.packages;
  const previousCustom = Email.customTransport;
  const message = { from: 'from@example.test', to: 'to@example.test' };
  let release;
  let started;
  const sendingStarted = new Promise(resolve => { started = resolve; });
  const pending = new Promise(resolve => { release = resolve; });

  try {
    // Use Nodemailer's actual URL parser without opening any sockets.
    nodemailer.createTransport = options => {
      const transport = createTransport(options);
      transport.sendMail = async mail => {
        if (mail.subject === 'pending') {
          started();
          await pending;
        }
        return transport;
      };
      const close = transport.close.bind(transport);
      transport.close = () => {
        transport.closed = true;
        close();
      };
      return transport;
    };
    Meteor.settings.packages = {};
    Email.customTransport = undefined;
    process.env.MAIL_URL = 'smtp://smtp.example.test?maxConnections=2';
    const first = await Email.sendAsync(message);
    test.isTrue(first.options.pool);
    test.equal(first.options.maxRequeues, 0);
    test.equal(first.options.maxConnections, 2);
    test.isTrue(first === await Email.sendAsync(message));

    const auth = { user: 'sender', pass: 'test' };
    const direct = await Email.sendAsync({ ...message, auth });
    test.isFalse(!!direct.options.pool);
    test.isTrue(first === await Email.sendAsync(message));

    Email.customTransport = async () => 'custom';
    test.equal(await Email.sendAsync(message), 'custom');
    Email.customTransport = undefined;
    test.isTrue(first === await Email.sendAsync(message));

    const sending = Email.sendAsync({ ...message, subject: 'pending' });
    await Promise.race([sendingStarted, sending]);
    process.env.MAIL_URL = 'smtp://smtp.example.test?pool=false';
    const replacement = await Email.sendAsync(message);
    test.isFalse(!!replacement.options.pool);
    test.isTrue(first !== replacement);
    test.isFalse(!!first.closed);
    release();
    test.isTrue(first === await sending);
    test.isTrue(first.closed);

    process.env.MAIL_URL = 'smtp://smtp.example.test?maxRequeues=2';
    const bounded = await Email.sendAsync(message);
    test.isTrue(bounded.options.pool);
    test.equal(bounded.options.maxRequeues, 2);

    process.env.MAIL_URL = 'smtp://smtp.example.test?pool=true';
    const explicit = await Email.sendAsync(message);
    test.isTrue(explicit.options.pool);
    test.isTrue(explicit === await Email.sendAsync({ ...message, auth }));

    delete process.env.MAIL_URL;
    Meteor.settings.packages = { email: { service: '1und1', user: 'test', password: 'first' } };
    const service = await Email.sendAsync(message);
    test.isTrue(service === await Email.sendAsync(message));
    Meteor.settings.packages.email.password = 'second';
    const rotated = await Email.sendAsync(message);
    test.isTrue(service !== rotated);
    test.isTrue(service.closed);
  } finally {
    release();
    nodemailer.createTransport = createTransport;
    EmailTest.clearTransport();
    if (previousUrl === undefined) delete process.env.MAIL_URL;
    else process.env.MAIL_URL = previousUrl;
    Meteor.settings.packages = previousPackages;
    Email.customTransport = previousCustom;
  }
});
