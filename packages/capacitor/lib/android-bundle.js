const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { randomBytes, X509Certificate } = require('crypto');
const execFile = require('util').promisify(require('child_process').execFile);

export function gradleWrapper(nativeDir) {
  // Batch launchers run in a shell. Invoke the wrapper from its working
  // directory so project paths containing shell metacharacters stay data.
  return process.platform === 'win32' ? '.\\gradlew.bat' : path.join(nativeDir, 'gradlew');
}

function jdk(tool, args, env) {
  const command = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', tool) : tool;
  return execFile(command, args, { env: { ...process.env, ...env } });
}

// Ask the Android Gradle plugin which certificate the selected variant uses.
// This includes signing configurations inherited from flavors or build types.
async function nativeSigningFingerprint(nativeDir, bundleVariant, env) {
  let stdout;
  try {
    ({ stdout } = await execFile(gradleWrapper(nativeDir), ['-q', '--console=plain', ':app:signingReport'], {
      cwd: nativeDir, env, shell: process.platform === 'win32',
    }));
  } catch (error) {
    throw new Error(`Gradle :app:signingReport failed for ${bundleVariant} (${error.code}). Check the native signing configuration.`);
  }
  const section = stdout.split(/^Variant: /m).slice(1).find(block => block.split(/\r?\n/, 1)[0] === bundleVariant);
  const fingerprint = section?.match(/^SHA-256: ((?:[\da-f]{2}:){31}[\da-f]{2})\s*$/im)?.[1].toUpperCase();
  if (!section || (!fingerprint && !/^Config: (?:null|none)\s*$/m.test(section))) {
    throw new Error(`Cannot determine the Gradle signing certificate for ${bundleVariant}. Check :app:signingReport.`);
  }
  return fingerprint;
}

export async function resolveBundleSigning({ nativeDir, bundleVariant, signingOptions }, nativeEnv) {
  const fingerprint = await nativeSigningFingerprint(nativeDir, bundleVariant, nativeEnv);
  const { keystorePath, keystorePassword, keystoreAlias, keystoreAliasPassword } = signingOptions;
  if (keystorePath || keystoreAlias || keystorePassword || keystoreAliasPassword) {
    if (!keystorePath || !keystoreAlias || !keystorePassword) {
      throw new Error('Capacitor Android bundle signing requires keystorePath, keystoreAlias and keystorePassword.');
    }
    const store = path.resolve(nativeDir, keystorePath);
    const { stdout: pem } = await jdk('keytool', ['-exportcert', '-rfc', '-keystore', store,
      '-alias', keystoreAlias, '-storepass:env', 'METEOR_BUNDLE_STORE_PASSWORD'], { METEOR_BUNDLE_STORE_PASSWORD: keystorePassword });
    const configuredFingerprint = new X509Certificate(pem).fingerprint256;
    if (fingerprint && fingerprint !== configuredFingerprint) {
      throw new Error(`Gradle and Capacitor select different signing certificates for ${bundleVariant}.`);
    }
    const gradleEnv = fingerprint ? undefined : {
      METEOR_BUNDLE_STORE_FILE: store,
      METEOR_BUNDLE_STORE_PASSWORD: keystorePassword,
      METEOR_BUNDLE_KEY_ALIAS: keystoreAlias,
      METEOR_BUNDLE_KEY_PASSWORD: keystoreAliasPassword || keystorePassword,
    };
    return { gradleEnv, verify: bundle => verifyWithFingerprint(bundle, configuredFingerprint) };
  }

  if (!fingerprint) {
    throw new Error(`Configure a Gradle release signingConfig for ${bundleVariant} or supply Capacitor android.buildOptions keystore settings.`);
  }
  return { verify: bundle => verifyWithFingerprint(bundle, fingerprint) };
}

// POSIX wrappers can drop environment variables with dots in their names.
// Configure the release build type only for a variant with no native signer.
const signingInitScript = `gradle.beforeProject { project ->
    if (project.path == ':app') {
        project.pluginManager.withPlugin('com.android.application') {
            project.androidComponents.finalizeDsl { android ->
                def name = 'meteorCapacitorUpload'
                while (android.signingConfigs.findByName(name) != null) {
                    name += '_'
                }
                def signing = android.signingConfigs.create(name)
                signing.storeFile = project.file(System.getenv('METEOR_BUNDLE_STORE_FILE'))
                signing.storePassword = System.getenv('METEOR_BUNDLE_STORE_PASSWORD')
                signing.keyAlias = System.getenv('METEOR_BUNDLE_KEY_ALIAS')
                signing.keyPassword = System.getenv('METEOR_BUNDLE_KEY_PASSWORD')
                android.buildTypes.getByName('release').signingConfig = signing
            }
        }
    }
}
`;

export async function withSigningInitScript(nativeDir, run) {
  // A relative argument keeps project paths with spaces out of the Windows shell.
  const gradleDir = path.join(nativeDir, '.gradle');
  await fs.mkdir(gradleDir, { recursive: true });
  const dir = await fs.mkdtemp(path.join(gradleDir, 'meteor-signing-'));
  try {
    const script = path.join(dir, 'signing.gradle');
    await fs.writeFile(script, signingInitScript);
    return await run(['--init-script', path.relative(nativeDir, script)]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function verifyWithFingerprint(bundle, fingerprint) {
  const required = ['BundleConfig.pb', 'base/manifest/AndroidManifest.xml'];
  const { stdout } = await jdk('jar', ['--list', '--file', bundle, ...required]);
  const entries = new Set(stdout.trim().split(/\r?\n/));
  if (!required.every(entry => entries.has(entry))) {
    throw new Error('Android App Bundle is missing its configuration or base module manifest.');
  }
  // jarsigner can exit successfully for an unsigned AAB without a JAR manifest.
  const { stdout: signerInfo } = await jdk('keytool', ['-printcert', '-rfc', '-jarfile', bundle]);
  const certificates = signerInfo.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || [];
  const pem = certificates.find(cert => new X509Certificate(cert).fingerprint256 === fingerprint);
  if (!pem) throw new Error('Android App Bundle signature verification failed: missing the selected signing certificate.');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meteor-bundle-cert-'));
  try {
    const cert = path.join(dir, 'signer.pem');
    const store = path.join(dir, 'trusted.p12');
    const password = randomBytes(24).toString('hex');
    await fs.writeFile(cert, pem);
    await jdk('keytool', ['-importcert', '-noprompt', '-alias', 'upload', '-file', cert, '-keystore', store,
      '-storetype', 'PKCS12', '-storepass:env', 'METEOR_BUNDLE_STORE_PASSWORD'], { METEOR_BUNDLE_STORE_PASSWORD: password });
    await jdk('jarsigner', ['-verify', '-strict', '-keystore', store, '-storepass:env',
      'METEOR_BUNDLE_STORE_PASSWORD', bundle, 'upload'], { METEOR_BUNDLE_STORE_PASSWORD: password });
  } catch (error) {
    throw new Error(`Android App Bundle signature verification failed for the selected signer: ${error.message}`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
