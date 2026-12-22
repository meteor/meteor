import argon2 from "argon2";
import { Accounts } from "meteor/accounts-base";
import { check, Match } from 'meteor/check';
import { hash as bcryptHash, compare as bcryptCompare } from 'bcrypt';

// Utility for grabbing user
const getUserById =
  async (id, options) =>
    await Meteor.users.findOneAsync(id, Accounts._addDefaultFieldSelector(options));

// User records have two fields that are used for password-based login:
// - 'services.password.bcrypt', which stores the bcrypt password, which will be deprecated
// - 'services.password.argon2', which stores the argon2 password
//
// When the client sends a password to the server, it can either be a
// string (the plaintext password) or an object with keys 'digest' and
// 'algorithm' (must be "sha-256" for now). The Meteor client always sends
// password objects { digest: *, algorithm: "sha-256" }, but DDP clients
// that don't have access to SHA can just send plaintext passwords as
// strings.
//
// When the server receives a plaintext password as a string, it always
// hashes it with SHA256 before passing it into bcrypt / argon2. When the server
// receives a password as an object, it asserts that the algorithm is
// "sha-256" and then passes the digest to bcrypt / argon2.

Accounts._bcryptRounds = () => Accounts._options.bcryptRounds || 10;

Accounts._argon2Enabled = () => Accounts._options.argon2Enabled || false;

const ARGON2_TYPES = {
  argon2i: argon2.argon2i,
  argon2d: argon2.argon2d,
  argon2id: argon2.argon2id
};

Accounts._argon2Type = () => ARGON2_TYPES[Accounts._options.argon2Type] || argon2.argon2id;
Accounts._argon2TimeCost = () => Accounts._options.argon2TimeCost || 2;
Accounts._argon2MemoryCost = () => Accounts._options.argon2MemoryCost || 19456;
Accounts._argon2Parallelism = () => Accounts._options.argon2Parallelism || 1;

/**
 * Extracts the string to be encrypted using bcrypt or Argon2 from the given `password`.
 *
 * @param {string|Object} password - The password provided by the client. It can be:
 *  - A plaintext string password.
 *  - An object with the following properties:
 *      @property {string} digest - The hashed password.
 *      @property {string} algorithm - The hashing algorithm used. Must be "sha-256".
 *
 * @returns {string} - The resulting password string to encrypt.
 *
 * @throws {Error} - If the `algorithm` in the password object is not "sha-256".
 */
const getPasswordString = password => {
  if (typeof password === "string") {
    password = SHA256(password);
  }
  else { // 'password' is an object
    if (password.algorithm !== "sha-256") {
      throw new Error("Invalid password hash algorithm. " +
        "Only 'sha-256' is allowed.");
    }
    password = password.digest;
  }
  return password;
};

/**
 * Encrypt the given `password` using either bcrypt or Argon2.
 * @param password can be a string (in which case it will be run through SHA256 before encryption) or an object with properties `digest` and `algorithm` (in which case we bcrypt or Argon2 `password.digest`).
 * @returns {Promise<string>} The encrypted password.
 */
const hashPassword = async (password) => {
  password = getPasswordString(password);
  if (Accounts._argon2Enabled() === true) {
    return await argon2.hash(password, {
      type: Accounts._argon2Type(),
      timeCost: Accounts._argon2TimeCost(),
      memoryCost: Accounts._argon2MemoryCost(),
      parallelism: Accounts._argon2Parallelism()
    });
  }
  else {
    return await bcryptHash(password, Accounts._bcryptRounds());
  }
};

// Extract the number of rounds used in the specified bcrypt hash.
const getRoundsFromBcryptHash = (hash) => {
  let rounds;
  if (hash) {
    const hashSegments = hash.split("$");
    if (hashSegments.length > 2) {
      rounds = parseInt(hashSegments[2], 10);
    }
  }
  return rounds;
};
Accounts._getRoundsFromBcryptHash = getRoundsFromBcryptHash;


/**
 * Extract readable parameters from an Argon2 hash string.
 * @param {string} hash - The Argon2 hash string.
 * @returns {object} An object containing the parsed parameters.
 * @throws {Error} If the hash format is invalid.
 */
function getArgon2Params(hash) {
  const regex = /^\$(argon2(?:i|d|id))\$v=\d+\$m=(\d+),t=(\d+),p=(\d+)/;

  const match = hash.match(regex);

  if (!match) {
    throw new Error("Invalid Argon2 hash format.");
  }

  const [, type, memoryCost, timeCost, parallelism] = match;

  return {
    type: ARGON2_TYPES[type],
    timeCost: parseInt(timeCost, 10),
    memoryCost: parseInt(memoryCost, 10),
    parallelism: parseInt(parallelism, 10)
  };
}

Accounts._getArgon2Params = getArgon2Params;

const getUserPasswordHash = user => {
  return user.services?.password?.argon2 || user.services?.password?.bcrypt;
};

Accounts._checkPasswordUserFields = { _id: 1, services: 1 };

const isBcrypt = (hash) => {
  // bcrypt hashes start with $2a$ or $2b$
  return hash.startsWith("$2");
};

const isArgon = (hash) => {
    // argon2 hashes start with $argon2i$, $argon2d$ or $argon2id$
    return hash.startsWith("$argon2");
}

const updateUserPasswordDefered = (user, formattedPassword) => {
  Meteor.defer(async () => {
    await updateUserPassword(user, formattedPassword);
  });
};

/**
 * Hashes the provided password and returns an object that can be used to update the user's password.
 * @param formattedPassword
 * @returns {Promise<{$set: {"services.password.bcrypt": string}}|{$unset: {"services.password.bcrypt": number}, $set: {"services.password.argon2": string}}>}
 */
const getUpdatorForUserPassword = async (formattedPassword) => {
  const encryptedPassword = await hashPassword(formattedPassword);
  if (Accounts._argon2Enabled() === false) {
    return {
      $set: {
        "services.password.bcrypt": encryptedPassword
      },
      $unset: {
        "services.password.argon2": 1
      }
    };
  }
  else if (Accounts._argon2Enabled() === true) {
    return {
      $set: {
        "services.password.argon2": encryptedPassword
      },
      $unset: {
        "services.password.bcrypt": 1
      }
    };
  }
};

const updateUserPassword = async (user, formattedPassword) => {
  const updator = await getUpdatorForUserPassword(formattedPassword);
  await Meteor.users.updateAsync({ _id: user._id }, updator);
};

/**
 * Checks whether the provided password matches the hashed password stored in the user's database record.
 *
 * @param {Object} user - The user object containing at least:
 *   @property {string} _id - The user's unique identifier.
 *   @property {Object} services - The user's services data.
 *   @property {Object} services.password - The user's password object.
 *   @property {string} [services.password.argon2] - The Argon2 hashed password.
 *   @property {string} [services.password.bcrypt] - The bcrypt hashed password, deprecated
 *
 * @param {string|Object} password - The password provided by the client. It can be:
 *   - A plaintext string password.
 *   - An object with the following properties:
 *       @property {string} digest - The hashed password.
 *       @property {string} algorithm - The hashing algorithm used. Must be "sha-256".
 *
 * @returns {Promise<Object>} - A result object with the following properties:
 *   @property {string} userId - The user's unique identifier.
 *   @property {Object} [error] - An error object if the password does not match or an error occurs.
 *
 * @throws {Error} - If an unexpected error occurs during the process.
 */
const checkPasswordAsync = async (user, password) => {
  const result = {
    userId: user._id
  };

  const formattedPassword = getPasswordString(password);
  const hash = getUserPasswordHash(user);


  const argon2Enabled = Accounts._argon2Enabled();
  if (argon2Enabled === false) {
    if (isArgon(hash)) {
      // this is a rollback feature, enabling to switch back from argon2 to bcrypt if needed
      // TODO : deprecate this
      console.warn("User has an argon2 password and argon2 is not enabled, rolling back to bcrypt encryption");
      const match = await argon2.verify(hash, formattedPassword);
      if (!match) {
        result.error = Accounts._handleError("Incorrect password", false);
      }
      else{
        // The password checks out, but the user's stored password needs to be updated to argon2
        updateUserPasswordDefered(user, { digest: formattedPassword, algorithm: "sha-256" });
      }
    }
    else {
      const hashRounds = getRoundsFromBcryptHash(hash);
      const match = await bcryptCompare(formattedPassword, hash);
      if (!match) {
        result.error = Accounts._handleError("Incorrect password", false);
      }
      else if (hash) {
        const paramsChanged = hashRounds !== Accounts._bcryptRounds();
        // The password checks out, but the user's bcrypt hash needs to be updated
        // to match current bcrypt settings
        if (paramsChanged === true) {
          updateUserPasswordDefered(user, { digest: formattedPassword, algorithm: "sha-256" });
        }
      }
    }
  }
  else if (argon2Enabled === true) {
    if (isBcrypt(hash)) {
      // migration code from bcrypt to argon2
      const match = await bcryptCompare(formattedPassword, hash);
      if (!match) {
        result.error = Accounts._handleError("Incorrect password", false);
      }
      else {
        // The password checks out, but the user's stored password needs to be updated to argon2
        updateUserPasswordDefered(user, { digest: formattedPassword, algorithm: "sha-256" });
      }
    }
    else {
      // argon2 password
      const argon2Params = getArgon2Params(hash);
      const match = await argon2.verify(hash, formattedPassword);
      if (!match) {
        result.error = Accounts._handleError("Incorrect password", false);
      }
      else if (hash) {
        const paramsChanged = argon2Params.memoryCost !== Accounts._argon2MemoryCost() ||
          argon2Params.timeCost !== Accounts._argon2TimeCost() ||
          argon2Params.parallelism !== Accounts._argon2Parallelism() ||
          argon2Params.type !== Accounts._argon2Type();
        if (paramsChanged === true) {
          // The password checks out, but the user's argon2 hash needs to be updated with the right params
          updateUserPasswordDefered(user, { digest: formattedPassword, algorithm: "sha-256" });
        }
      }
    }
  }


  return result;
};

Accounts._checkPasswordAsync = checkPasswordAsync;

///
/// LOGIN
///



const passwordValidator = Match.OneOf(
  Match.Where(str => Match.test(str, String) && str.length <= (Meteor.settings?.packages?.accounts?.passwordMaxLength || 256)), {
    digest: Match.Where(str => Match.test(str, String) && str.length === 64),
    algorithm: Match.OneOf('sha-256')
  }
);

// Handler to login with a password.
//
// The Meteor client sets options.password to an object with keys
// 'digest' (set to SHA256(password)) and 'algorithm' ("sha-256").
//
// For other DDP clients which don't have access to SHA, the handler
// also accepts the plaintext password in options.password as a string.
//
// (It might be nice if servers could turn the plaintext password
// option off. Or maybe it should be opt-in, not opt-out?
// Accounts.config option?)
//
// Note that neither password option is secure without SSL.
//
/** An invalid context is dropped. `localStorage.getItem` returns null when nothing is stored. */
const clientContextOrNull = value =>
  Accounts._isValid2faClientContext?.(value) ? value : null;

/**
 * Ask accounts-2fa to enforce the second factor. Falls back to the historical
 * synchronous check when an older accounts-2fa (without `_enforce2faOnLogin`) is installed.
 * The fallback throws. The new path returns a Meteor.Error so the caller can keep `userId`,
 * but only after the app opts in. Otherwise the error is thrown, as before.
 */
const enforceSecondFactor = async (user, code, method, context) => {
  if (Accounts._enforce2faOnLogin) {
    const twoFactorError = await Accounts._enforce2faOnLogin({ user, code, method, context });
    if (twoFactorError && !Accounts._2faPolicyOptedIn?.()) {
      throw twoFactorError;
    }
    return twoFactorError;
  }
  if (!Accounts._check2faEnabled?.(user)) {
    return undefined;
  }
  if (!code) {
    Accounts._handleError('2FA code must be informed', true, 'no-2fa-code');
  }
  if (
    !Accounts._isTokenValid(
      user.services.twoFactorAuthentication.secret,
      code
    )
  ) {
    Accounts._handleError('Invalid 2FA code', true, 'invalid-2fa-code');
  }
  return undefined;
};

// Reads the user again: the caller has just verified an address, and the
// second-factor decision must see it as verified.
const secondFactorBlocksSession = async (userId, connection, loginMethod) => {
  const user = await getUserById(userId, { fields: { services: 1, emails: 1 } });
  if (Accounts._is2faRequired) {
    const decision = await Accounts._is2faRequired(user, {
      loginMethod,
      connection,
      clientContext: null,
    });
    return decision.required;
  }
  return !!Accounts._check2faEnabled?.(user);
};

Accounts.registerLoginHandler("password", async function (options) {
  if (!options.password)
    return undefined; // don't handle

  check(options, {
    user: Accounts._userQueryValidator,
    password: passwordValidator,
    code: Match.Optional(Match.Where(value => {
      const pattern = Accounts._2faCodeMatch || Match.NonEmptyString;
      return Match.test(value, pattern);
    })),
    twoFactorMethod: Match.Optional(Match.OneOf('otp', 'email')),
    twoFactorContext: Match.Optional(Match.Any),
  });


  const user = await Accounts._findUserByQuery(options.user, {fields: {
    services: 1,
    emails: 1,
    ...Accounts._checkPasswordUserFields,
  }});
  if (!user) {
    Accounts._handleError("User not found");
  }

  if (!getUserPasswordHash(user)) {
    Accounts._handleError("User has no password set");
  }

  const result = await checkPasswordAsync(user, options.password);
  // Once the app opts in, returning { userId, error } (instead of throwing) lets
  // validateLoginAttempt see the user, so an account lockout still applies
  // during the second factor. Without an opt-in, enforceSecondFactor throws.
  if (!result.error) {
    const twoFactorError = await enforceSecondFactor(
      user,
      options.code,
      options.twoFactorMethod,
      {
        loginMethod: 'password',
        connection: this.connection,
        clientContext: clientContextOrNull(options.twoFactorContext),
      }
    );
    if (twoFactorError) {
      result.error = twoFactorError;
    }
  }

  return result;
});

///
/// CHANGING
///

/**
 * @summary Change a user's username asynchronously. Use this instead of updating the
 * database directly. The operation will fail if there is an existing user
 * with a username only differing in case.
 * @locus Server
 * @param {String} userId The ID of the user to update.
 * @param {String} newUsername A new username for the user.
 * @importFromPackage accounts-base
 */
Accounts.setUsername = async (userId, newUsername) => {
  check(userId, Match.NonEmptyString);
  check(newUsername, Match.NonEmptyString);

    const user = await getUserById(userId, {
      fields: {
        username: 1,
      }
    });

    if (!user) {
      Accounts._handleError("User not found");
    }

    const oldUsername = user.username;

    // Perform a case insensitive check for duplicates before update
    await Accounts._checkForCaseInsensitiveDuplicates('username',
      'Username', newUsername, user._id);

    await Meteor.users.updateAsync({ _id: user._id }, { $set: { username: newUsername } });

    // Perform another check after update, in case a matching user has been
    // inserted in the meantime
    try {
      await Accounts._checkForCaseInsensitiveDuplicates('username',
        'Username', newUsername, user._id);
    } catch (ex) {
      // Undo update if the check fails
      await Meteor.users.updateAsync({ _id: user._id }, { $set: { username: oldUsername } });
      throw ex;
    }
  };

// Let the user change their own password if they know the old
// password. `oldPassword` and `newPassword` should be objects with keys
// `digest` and `algorithm` (representing the SHA256 of the password).
Meteor.methods(
  {
    changePassword: async function(oldPassword, newPassword) {
      check(oldPassword, passwordValidator);
      check(newPassword, passwordValidator);

      if (!this.userId) {
        throw new Meteor.Error(401, "Must be logged in");
      }

      const user = await getUserById(this.userId, {
        fields: {
          services: 1,
          ...Accounts._checkPasswordUserFields
        }
      });
      if (!user) {
        Accounts._handleError("User not found");
      }

      if (!getUserPasswordHash(user)) {
        Accounts._handleError("User has no password set");
      }

      const result = await checkPasswordAsync(user, oldPassword);
      if (result.error) {
        throw result.error;
      }

      // It would be better if this removed ALL existing tokens and replaced
      // the token for the current connection with a new one, but that would
      // be tricky, so we'll settle for just replacing all tokens other than
      // the one for the current connection.
      const currentToken = Accounts._getLoginToken(this.connection.id);
      const updator = await getUpdatorForUserPassword(newPassword);

      await Meteor.users.updateAsync(
        { _id: this.userId },
        {
          $set: updator.$set,
          $pull: {
            "services.resume.loginTokens": { hashedToken: { $ne: currentToken } }
          },
          // Pending email verification links would still log the user in.
          $unset: {
            "services.password.reset": 1,
            "services.email.verificationTokens": 1,
            ...updator.$unset
          }
        }
      );

      return { passwordChanged: true };
    }
  });


// Force change the users password.

/**
 * @summary Forcibly change the password for a user.
 * @locus Server
 * @param {String} userId The id of the user to update.
 * @param {String} newPlaintextPassword A new password for the user.
 * @param {Object} [options]
 * @param {Object} options.logout Logout all current connections with this userId (default: true)
 * @importFromPackage accounts-base
 */
Accounts.setPasswordAsync =
  async (userId, newPlaintextPassword, options) => {
    check(userId, String);
    check(newPlaintextPassword, Match.Where(str => Match.test(str, String) && str.length <= (Meteor.settings?.packages?.accounts?.passwordMaxLength || 256)));
    check(options, Match.Maybe({ logout: Boolean }));
    options = { logout: true, ...options };

    const user = await getUserById(userId, { fields: { _id: 1 } });
    if (!user) {
      throw new Meteor.Error(403, "User not found");
    }

    let updator = await getUpdatorForUserPassword(newPlaintextPassword);
    updator.$unset = updator.$unset || {};
    updator.$unset["services.password.reset"] = 1;
    // Pending email verification links would still log the user in.
    updator.$unset["services.email.verificationTokens"] = 1;

    if (options.logout) {
      updator.$unset["services.resume.loginTokens"] = 1;
    }

    await Meteor.users.updateAsync({ _id: user._id }, updator);
  };

///
/// RESETTING VIA EMAIL
///

// Utility for plucking addresses from emails
const pluckAddresses = (emails = []) => emails.map(email => email.address);

// Method called by a user to request a password reset email. This is
// the start of the reset process.
Meteor.methods({forgotPassword: async options => {
  check(options, {email: String})

  const user = await Accounts.findUserByEmail(options.email, { fields: { emails: 1 } });

  if (!user) {
    if (Accounts._options.ambiguousErrorMessages ?? true) return;
    Accounts._handleError("User not found");
  }

  const emails = pluckAddresses(user.emails);
  const caseSensitiveEmail = emails.find(
    email => email.toLowerCase() === options.email.toLowerCase()
  );

  await Accounts.sendResetPasswordEmail(user._id, caseSensitiveEmail);
}});

/**
 * @summary Asynchronously generates a reset token and saves it into the database.
 * @locus Server
 * @param {String} userId The id of the user to generate the reset token for.
 * @param {String} email Which address of the user to generate the reset token for. This address must be in the user's `emails` list. If `null`, defaults to the first email in the list.
 * @param {String} reason `resetPassword` or `enrollAccount`.
 * @param {Object} [extraTokenData] Optional additional data to be added into the token record.
 * @returns {Promise<Object>} Promise of an object with {email, user, token} values.
 * @importFromPackage accounts-base
 */
Accounts.generateResetToken =
  async (userId, email, reason, extraTokenData) => {
  // Make sure the user exists, and email is one of their addresses.
  // Don't limit the fields in the user object since the user is returned
  // by the function and some other fields might be used elsewhere.
  const user = await getUserById(userId);
  if (!user) {
    Accounts._handleError("Can't find user");
  }

  // pick the first email if we weren't passed an email.
  if (!email && user.emails && user.emails[0]) {
    email = user.emails[0].address;
  }

  // make sure we have a valid email
  if (!email ||
    !(pluckAddresses(user.emails).includes(email))) {
    Accounts._handleError("No such email for user.");
  }

  const token = Random.secret();
  const tokenRecord = {
    token,
    email,
    when: new Date()
  };

  if (reason === 'resetPassword') {
    tokenRecord.reason = 'reset';
  } else if (reason === 'enrollAccount') {
    tokenRecord.reason = 'enroll';
  } else if (reason) {
    // fallback so that this function can be used for unknown reasons as well
    tokenRecord.reason = reason;
  }

  if (extraTokenData) {
    Object.assign(tokenRecord, extraTokenData);
  }
  // if this method is called from the enroll account work-flow then
  // store the token record in 'services.password.enroll' db field
  // else store the token record in in 'services.password.reset' db field
  if (reason === "enrollAccount") {
    await Meteor.users.updateAsync(
      { _id: user._id },
      {
        $set: {
          "services.password.enroll": tokenRecord
        }
      }
    );
    // before passing to template, update user object with new token
    Meteor._ensure(user, "services", "password").enroll = tokenRecord;
  }
  else {
    await Meteor.users.updateAsync(
      { _id: user._id },
      {
        $set: {
          "services.password.reset": tokenRecord
        }
      }
    );
    // before passing to template, update user object with new token
    Meteor._ensure(user, "services", "password").reset = tokenRecord;
  }

  return { email, user, token };
};

/**
 * @summary Generates asynchronously an e-mail verification token and saves it into the database.
 * @locus Server
 * @param {String} userId The id of the user to generate the  e-mail verification token for.
 * @param {String} email Which address of the user to generate the e-mail verification token for. This address must be in the user's `emails` list. If `null`, defaults to the first unverified email in the list.
 * @param {Object} [extraTokenData] Optional additional data to be added into the token record.
 * @returns {Promise<Object>} Promise of an object with {email, user, token} values.
 * @importFromPackage accounts-base
 */
Accounts.generateVerificationToken =
  async (userId, email, extraTokenData) => {
  // Make sure the user exists, and email is one of their addresses.
  // Don't limit the fields in the user object since the user is returned
  // by the function and some other fields might be used elsewhere.
  const user = await getUserById(userId);
  if (!user) {
    Accounts._handleError("Can't find user");
  }

  // pick the first unverified email if we weren't passed an email.
  if (!email) {
    const emailRecord = (user.emails || []).find(e => !e.verified);
    email = (emailRecord || {}).address;

    if (!email) {
      Accounts._handleError("That user has no unverified email addresses.");
    }
  }

  // make sure we have a valid email
  if (!email ||
    !(pluckAddresses(user.emails).includes(email))) {
    Accounts._handleError("No such email for user.");
  }

  const token = Random.secret();
  const tokenRecord = {
    token,
    // TODO: This should probably be renamed to "email" to match reset token record.
    address: email,
    when: new Date()
  };

  if (extraTokenData) {
    Object.assign(tokenRecord, extraTokenData);
  }

  await Meteor.users.updateAsync({_id: user._id}, {$push: {
    'services.email.verificationTokens': tokenRecord
  }});

  // before passing to template, update user object with new token
  Meteor._ensure(user, 'services', 'email');
  if (!user.services.email.verificationTokens) {
    user.services.email.verificationTokens = [];
  }
  user.services.email.verificationTokens.push(tokenRecord);

  return {email, user, token};
};


// send the user an email with a link that when opened allows the user
// to set a new password, without the old password.

/**
 * @summary Send an email asynchronously with a link the user can use to reset their password.
 * @locus Server
 * @param {String} userId The id of the user to send email to.
 * @param {String} [email] Optional. Which address of the user's to send the email to. This address must be in the user's `emails` list. Defaults to the first email in the list.
 * @param {Object} [extraTokenData] Optional additional data to be added into the token record.
 * @param {Object} [extraParams] Optional additional params to be added to the reset url.
 * @returns {Promise<Object>} Promise of an object with {email, user, token, url, options} values.
 * @importFromPackage accounts-base
 */
Accounts.sendResetPasswordEmail =
  async (userId, email, extraTokenData, extraParams) => {
    const { email: realEmail, user, token } =
      await Accounts.generateResetToken(userId, email, 'resetPassword', extraTokenData);
    const url = await Accounts._resolvePromise(Accounts.urls.resetPassword(token, extraParams));
    const options = await Accounts.generateOptionsForEmail(realEmail, user, url, 'resetPassword');
    await Email.sendAsync(options);

    if (Meteor.isDevelopment && !Meteor.isPackageTest) {
      console.log(`\nReset password URL: ${ url }`);
    }
    return { email: realEmail, user, token, url, options };
  };

// send the user an email informing them that their account was created, with
// a link that when opened both marks their email as verified and forces them
// to choose their password. The email must be one of the addresses in the
// user's emails field, or undefined to pick the first email automatically.
//
// This is not called automatically. It must be called manually if you
// want to use enrollment emails.

/**
 * @summary Send an email asynchronously with a link the user can use to set their initial password.
 * @locus Server
 * @param {String} userId The id of the user to send email to.
 * @param {String} [email] Optional. Which address of the user's to send the email to. This address must be in the user's `emails` list. Defaults to the first email in the list.
 * @param {Object} [extraTokenData] Optional additional data to be added into the token record.
 * @param {Object} [extraParams] Optional additional params to be added to the enrollment url.
 * @returns {Promise<Object>} Promise of an object {email, user, token, url, options} values.
 * @importFromPackage accounts-base
 */
Accounts.sendEnrollmentEmail =
  async (userId, email, extraTokenData, extraParams) => {

    const { email: realEmail, user, token } =
      await Accounts.generateResetToken(userId, email, 'enrollAccount', extraTokenData);

    const url = await Accounts._resolvePromise(Accounts.urls.enrollAccount(token, extraParams));

    const options =
      await Accounts.generateOptionsForEmail(realEmail, user, url, 'enrollAccount');

    await Email.sendAsync(options);
    if (Meteor.isDevelopment && !Meteor.isPackageTest) {
      console.log(`\nEnrollment email URL: ${ url }`);
    }
    return { email: realEmail, user, token, url, options };
  };


// Take token from sendResetPasswordEmail or sendEnrollmentEmail, change
// the users password, and log them in.
Meteor.methods(
  {
    resetPassword:
      async function (...args) {
        const token = args[0];
        const newPassword = args[1];
        return await Accounts._loginMethod(
          this,
          "resetPassword",
          args,
          "password",
          async () => {
            check(token, String);
            check(newPassword, passwordValidator);
            let user = await Meteor.users.findOneAsync(
              { "services.password.reset.token": token },
              {
                fields: {
                  services: 1,
                  emails: 1,
                }
              }
            );

            let isEnroll = false;
            // if token is in services.password.reset db field implies
            // this method is was not called from enroll account workflow
            // else this method is called from enroll account workflow
            if (!user) {
              user = await Meteor.users.findOneAsync(
                { "services.password.enroll.token": token },
                {
                  fields: {
                    services: 1,
                    emails: 1,
                  }
                }
              );
              isEnroll = true;
            }
            if (!user) {
              throw new Meteor.Error(403, "Token expired");
            }
            let tokenRecord = {};
            if (isEnroll) {
              tokenRecord = user.services.password.enroll;
            } else {
              tokenRecord = user.services.password.reset;
            }
            const { when, email } = tokenRecord;
            let tokenLifetimeMs = Accounts._getPasswordResetTokenLifetimeMs();
            if (isEnroll) {
              tokenLifetimeMs = Accounts._getPasswordEnrollTokenLifetimeMs();
            }
            const currentTimeMs = Date.now();
            if ((currentTimeMs - when) > tokenLifetimeMs)
              throw new Meteor.Error(403, "Token expired");
            if (!(pluckAddresses(user.emails).includes(email)))
              return {
                userId: user._id,
                error: new Meteor.Error(403, "Token has invalid email address")
              };

            // NOTE: We're about to invalidate tokens on the user, who we might be
            // logged in as. Make sure to avoid logging ourselves out if this
            // happens. But also make sure not to leave the connection in a state
            // of having a bad token set if things fail.
            const oldToken = Accounts._getLoginToken(this.connection.id);
            // The token belongs to whoever is on this connection. That can be
            // a different user than the account whose password is being reset.
            const connectionUserId = this.userId;
            Accounts._setLoginToken(user._id, this.connection, null);
            const resetToOldToken = () =>
              Accounts._setLoginToken(connectionUserId, this.connection, oldToken);

            const updator = await getUpdatorForUserPassword(newPassword);

            try {
              // Update the user record by:
              // - Changing the password to the new one
              // - Forgetting about the reset token or enroll token that was just used
              // - Forgetting about pending email verification tokens, which would
              //   otherwise still log the user in after the password change
              // - Verifying their email, since they got the password reset via email.
              let affectedRecords = {};
              // if reason is enroll then check services.password.enroll.token field for affected records
              if (isEnroll) {
                affectedRecords = await Meteor.users.updateAsync(
                  {
                    _id: user._id,
                    "emails.address": email,
                    "services.password.enroll.token": token
                  },
                  {
                    $set: {
                      "emails.$.verified": true,
                      ...updator.$set
                    },
                    $unset: {
                      "services.password.enroll": 1,
                      "services.email.verificationTokens": 1,
                      ...updator.$unset
                    }
                  });
              }
              else {
                affectedRecords = await Meteor.users.updateAsync(
                  {
                    _id: user._id,
                    "emails.address": email,
                    "services.password.reset.token": token
                  },
                  {
                    $set: {
                      "emails.$.verified": true,
                      ...updator.$set
                    },
                    $unset: {
                      "services.password.reset": 1,
                      "services.email.verificationTokens": 1,
                      ...updator.$unset
                    }
                  });
              }
              if (affectedRecords !== 1)
                return {
                  userId: user._id,
                  error: new Meteor.Error(403, "Invalid email")
                };

              // Replace all valid login tokens with new ones (changing
              // password should invalidate existing sessions).
              await Accounts._clearAllLoginTokens(user._id);
            } catch (err) {
              resetToOldToken();
              throw err;
            }

            if (await secondFactorBlocksSession(
              user._id,
              this.connection,
              isEnroll ? 'enrollAccount' : 'resetPassword'
            )) {
              return {
                userId: user._id,
                error: Accounts._handleError(
                  'Changed password, but user not logged in because 2FA is enabled',
                  false,
                  '2fa-enabled'
                ),
              };
            }
            return { userId: user._id };
          }
        );
      }
  }
);

///
/// EMAIL VERIFICATION
///


// send the user an email with a link that when opened marks that
// address as verified

/**
 * @summary Send an email asynchronously with a link the user can use verify their email address.
 * @locus Server
 * @param {String} userId The id of the user to send email to.
 * @param {String} [email] Optional. Which address of the user's to send the email to. This address must be in the user's `emails` list. Defaults to the first unverified email in the list.
 * @param {Object} [extraTokenData] Optional additional data to be added into the token record.
 * @param {Object} [extraParams] Optional additional params to be added to the verification url.
 * @returns {Promise<Object>} Promise of an object with {email, user, token, url, options} values.
 * @importFromPackage accounts-base
 */
Accounts.sendVerificationEmail =
  async (userId, email, extraTokenData, extraParams) => {
    // XXX Also generate a link using which someone can delete this
    // account if they own said address but weren't those who created
    // this account.

    const { email: realEmail, user, token } =
      await Accounts.generateVerificationToken(userId, email, extraTokenData);
    const url = await Accounts._resolvePromise(Accounts.urls.verifyEmail(token, extraParams));
    const options = await Accounts.generateOptionsForEmail(realEmail, user, url, 'verifyEmail');
    await Email.sendAsync(options);
    if (Meteor.isDevelopment && !Meteor.isPackageTest) {
      console.log(`\nVerification email URL: ${ url }`);
    }
    return { email: realEmail, user, token, url, options };
  };

// Take token from sendVerificationEmail, mark the email as verified,
// and log them in.
Meteor.methods(
  {
    verifyEmail: async function (...args) {
      const token = args[0];
      return await Accounts._loginMethod(
        this,
        "verifyEmail",
        args,
        "password",
        async () => {
          check(token, String);

          const user = await Meteor.users.findOneAsync(
            { 'services.email.verificationTokens.token': token },
            {
              fields: {
                services: 1,
                emails: 1,
              }
            }
          );
          if (!user)
            throw new Meteor.Error(403, "Verify email link expired");

          const tokenRecord =
            await user
              .services.email.verificationTokens.find(t => t.token == token);

          if (!tokenRecord)
            return {
              userId: user._id,
              error: new Meteor.Error(403, "Verify email link expired")
            };

          const tokenIssuedAtMs = new Date(tokenRecord.when).getTime();
          if (Number.isNaN(tokenIssuedAtMs) ||
            (Date.now() - tokenIssuedAtMs) > Accounts._getEmailVerificationTokenLifetimeMs())
            return {
              userId: user._id,
              error: new Meteor.Error(403, "Verify email link expired")
            };

          const emailIndex =
            user.emails.findIndex(e => e.address == tokenRecord.address);

          if (emailIndex === -1)
            return {
              userId: user._id,
              error: new Meteor.Error(403, "Verify email link is for unknown address")
            };

          // Consume the token and verify its address in one conditional write.
          // The query matches two arrays, which makes 'emails.$' ambiguous, so
          // address the email by the index read above. The selector re-checks
          // that index, and a plain index (unlike arrayFilters) also works with
          // minimongo and with schema validators attached to Meteor.users.
          const affectedRecords = await Meteor.users.updateAsync(
            {
              _id: user._id,
              [`emails.${emailIndex}.address`]: tokenRecord.address,
              'services.email.verificationTokens': {
                $elemMatch: {token, address: tokenRecord.address}
              }
            },
            {
              $set: { [`emails.${emailIndex}.verified`]: true },
              $pull: { 'services.email.verificationTokens': { address: tokenRecord.address } }
            });

          if (affectedRecords !== 1) {
            return {
              userId: user._id,
              error: new Meteor.Error(403, "Verify email link expired")
            };
          }

          if (await secondFactorBlocksSession(user._id, this.connection, 'verifyEmail')) {
            return {
              userId: user._id,
              error: Accounts._handleError(
                'Email verified, but user not logged in because 2FA is enabled',
                false,
                '2fa-enabled'
              ),
            };
          }
          return { userId: user._id };
        }
      );
    }
  });


/**
 * @summary Asynchronously replace an email address for a user. Use this instead of directly
 * updating the database. The operation will fail if there is a different user
 * with an email only differing in case. If the specified user has an existing
 * email only differing in case however, we replace it.
 * @locus Server
 * @param {String} userId The ID of the user to update.
 * @param {String} oldEmail The email address to replace.
 * @param {String} newEmail The new email address to use.
 * @param {Boolean} [verified] Optional - whether the new email address should
 * be marked as verified. Defaults to false.
 * @importFromPackage accounts-base
 */
Accounts.replaceEmailAsync = async (userId, oldEmail, newEmail, verified) => {
  check(userId, Match.NonEmptyString);
  check(oldEmail, Match.NonEmptyString);
  check(newEmail, Match.NonEmptyString);
  check(verified, Match.Optional(Boolean));

  if (verified === void 0) {
    verified = false;
  }

  const user = await getUserById(userId, { fields: { _id: 1 } });
  if (!user)
    throw new Meteor.Error(403, "User not found");

  // Ensure no user already has this new email
  await Accounts._checkForCaseInsensitiveDuplicates(
    "emails.address",
    "Email",
    newEmail,
    user._id
  );

  const result = await Meteor.users.updateAsync(
    { _id: user._id, 'emails.address': oldEmail },
    { $set: { 'emails.$.address': newEmail, 'emails.$.verified': verified } }
  );
  
  if (result.modifiedCount === 0) {
    throw new Meteor.Error(404, "No user could be found with old email");
  }
};

/**
 * @summary Asynchronously add an email address for a user. Use this instead of directly
 * updating the database. The operation will fail if there is a different user
 * with an email only differing in case. If the specified user has an existing
 * email only differing in case however, we replace it.
 * @locus Server
 * @param {String} userId The ID of the user to update.
 * @param {String} newEmail A new email address for the user.
 * @param {Boolean} [verified] Optional - whether the new email address should
 * be marked as verified. Defaults to false.
 * @importFromPackage accounts-base
 */
Accounts.addEmailAsync = async (userId, newEmail, verified) => {
  check(userId, Match.NonEmptyString);
  check(newEmail, Match.NonEmptyString);
  check(verified, Match.Optional(Boolean));

  if (verified === void 0) {
    verified = false;
  }

  const user = await getUserById(userId, { fields: { emails: 1 } });
  if (!user) throw new Meteor.Error(403, "User not found");

  // Allow users to change their own email to a version with a different case

  // We don't have to call checkForCaseInsensitiveDuplicates to do a case
  // insensitive check across all emails in the database here because: (1) if
  // there is no case-insensitive duplicate between this user and other users,
  // then we are OK and (2) if this would create a conflict with other users
  // then there would already be a case-insensitive duplicate and we can't fix
  // that in this code anyway.
  const caseInsensitiveRegExp = new RegExp(
    `^${Meteor._escapeRegExp(newEmail)}$`,
    "i"
  );

  // TODO: This is a linear search. If we have a lot of emails.
  //  we should consider using a different data structure.
  const updatedEmail = async (emails = [], _id) => {
    let updated = false;
    for (const email of emails) {
      if (caseInsensitiveRegExp.test(email.address)) {
        await Meteor.users.updateAsync(
          {
            _id: _id,
            "emails.address": email.address,
          },
          {
            $set: {
              "emails.$.address": newEmail,
              "emails.$.verified": verified,
            },
          }
        );
        updated = true;
      }
    }
    return updated;
  };
  const didUpdateOwnEmail = await updatedEmail(user.emails, user._id);

  // In the other updates below, we have to do another call to
  // checkForCaseInsensitiveDuplicates to make sure that no conflicting values
  // were added to the database in the meantime. We don't have to do this for
  // the case where the user is updating their email address to one that is the
  // same as before, but only different because of capitalization. Read the
  // big comment above to understand why.

  if (didUpdateOwnEmail) {
    return;
  }

  // Perform a case insensitive check for duplicates before update
  await Accounts._checkForCaseInsensitiveDuplicates(
    "emails.address",
    "Email",
    newEmail,
    user._id
  );

  await Meteor.users.updateAsync(
    {
      _id: user._id,
    },
    {
      $addToSet: {
        emails: {
          address: newEmail,
          verified: verified,
        },
      },
    }
  );

  // Perform another check after update, in case a matching user has been
  // inserted in the meantime
  try {
    await Accounts._checkForCaseInsensitiveDuplicates(
      "emails.address",
      "Email",
      newEmail,
      user._id
    );
  } catch (ex) {
    // Undo update if the check fails
    await Meteor.users.updateAsync(
      { _id: user._id },
      { $pull: { emails: { address: newEmail } } }
    );
    throw ex;
  }
};

/**
 * @summary Remove an email address asynchronously for a user. Use this instead of updating
 * the database directly.
 * @locus Server
 * @param {String} userId The ID of the user to update.
 * @param {String} email The email address to remove.
 * @importFromPackage accounts-base
 */
Accounts.removeEmail =
  async (userId, email) => {
    check(userId, Match.NonEmptyString);
    check(email, Match.NonEmptyString);

    const user = await getUserById(userId, { fields: { _id: 1 } });
    if (!user)
      throw new Meteor.Error(403, "User not found");

    await Meteor.users.updateAsync({ _id: user._id },
      { $pull: { emails: { address: email } } });
  }

///
/// CREATING USERS
///

// Shared createUser function called from the createUser method, both
// if originates in client or server code. Calls user provided hooks,
// does the actual user insertion.
//
// returns the user id
const createUser =
  async options => {
    // Unknown keys allowed, because a onCreateUserHook can take arbitrary
    // options.
    check(options, Match.ObjectIncluding({
      username: Match.Optional(String),
      email: Match.Optional(String),
      password: Match.Optional(passwordValidator)
    }));

    const { username, email, password } = options;
    if (!username && !email)
      throw new Meteor.Error(400, "Need to set a username or email");

    const user = { services: {} };
    if (password) {
      const hashed = await hashPassword(password);
      const argon2Enabled = Accounts._argon2Enabled();
      if (argon2Enabled === false) {
        user.services.password = { bcrypt: hashed };
      }
      else {
        user.services.password = { argon2: hashed };
      }
    }

    return await Accounts._createUserCheckingDuplicates({ user, email, username, options });
  };

// method for create user. Requests come from the client.
Meteor.methods(
  {
    createUser: async function (...args) {
      const options = args[0];
      return await Accounts._loginMethod(
        this,
        "createUser",
        args,
        "password",
        async () => {
          // createUser() above does more checking.
          check(options, Object);
          if (Accounts._options.forbidClientAccountCreation)
            return {
              error: new Meteor.Error(403, "Signups forbidden")
            };

          const userId = await Accounts.createUserVerifyingEmail(options);

          // client gets logged in as the new user afterwards.
          return { userId: userId };
        }
      );
    }
  });

/**
 * @summary Creates an user asynchronously and sends an email if `options.email` is informed.
 * Then if the `sendVerificationEmail` option from the `Accounts` package is
 * enabled, you'll send a verification email if `options.password` is informed,
 * otherwise you'll send an enrollment email.
 * @locus Server
 * @param {Object} options The options object to be passed down when creating
 * the user
 * @param {String} options.username A unique name for this user.
 * @param {String} options.email The user's email address.
 * @param {String} options.password The user's password. This is __not__ sent in plain text over the wire.
 * @param {Object} options.profile The user's profile, typically including the `name` field.
 * @importFromPackage accounts-base
 * */
Accounts.createUserVerifyingEmail =
  async (options) => {
    options = { ...options };
    // Create user. result contains id and token.
    const userId = await createUser(options);
    // safety belt. createUser is supposed to throw on error. send 500 error
    // instead of sending a verification email with empty userid.
    if (!userId)
      throw new Error("createUser failed to insert new user");

    // If `Accounts._options.sendVerificationEmail` is set, register
    // a token to verify the user's primary email, and send it to
    // that address.
    if (options.email && Accounts._options.sendVerificationEmail) {
      if (options.password) {
        await Accounts.sendVerificationEmail(userId, options.email);
      } else {
        await Accounts.sendEnrollmentEmail(userId, options.email);
      }
    }

    return userId;
  };

// Create user directly on the server.
//
// Unlike the client version, this does not log you in as this user
// after creation.
//
// returns Promise<userId> or throws an error if it can't create
//
// XXX add another argument ("server options") that gets sent to onCreateUser,
// which is always empty when called from the createUser method? eg, "admin:
// true", which we want to prevent the client from setting, but which a custom
// method calling Accounts.createUser could set?
//

Accounts.createUserAsync = createUser

// Create user directly on the server.
//
// Unlike the client version, this does not log you in as this user
// after creation.
//
// returns userId or throws an error if it can't create
//
// XXX add another argument ("server options") that gets sent to onCreateUser,
// which is always empty when called from the createUser method? eg, "admin:
// true", which we want to prevent the client from setting, but which a custom
// method calling Accounts.createUser could set?
//

Accounts.createUser = Accounts.createUserAsync;

///
/// PASSWORD-SPECIFIC INDEXES ON USERS
///
const createPasswordIndexes = async (users) => {
  await users.createIndexAsync('services.email.verificationTokens.token',
    { unique: true, sparse: true });
  await users.createIndexAsync('services.password.reset.token',
    { unique: true, sparse: true });
  await users.createIndexAsync('services.password.enroll.token',
    { unique: true, sparse: true });
};

await createPasswordIndexes(Meteor.users);
Accounts.onUsersCollectionChanged(users => {
  createPasswordIndexes(users).catch(err => {
    console.error('Failed to create password indexes:', err);
  });
});
