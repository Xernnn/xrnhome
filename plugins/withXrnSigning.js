// Signs release builds with the owner's release key, the one the other xrn phone apps (xrnrule,
// xrnloop, xrnimg, xrnnote, xrncal, xrnmail, xrnkey's keyboard) are signed with. It is read from
// ../xrn-signing.properties beside the repo (storeFile, storePassword, keyAlias, keyPassword;
// storeFile relative to that file's folder), which is in no repo, so a signed build runs from the
// main checkout. Without that file a release build is left unsigned: never signed with the React
// Native template's debug key, as release builds were until 1.4, whose private half anyone can
// download and sign an update with. scripts/release.mjs refuses to build without the file and
// checks the APK's signer against the one pinned in its config before anything goes up.
const { withAppBuildGradle } = require("expo/config-plugins");

const MARK = "// xrn signing";

const LOADER = `${MARK}: the owner's release key, from ../xrn-signing.properties beside the repo (plugins/withXrnSigning.js)
def xrnSigningFile = new File(rootDir.getAbsoluteFile().getParentFile().getParentFile(), "xrn-signing.properties")
def xrnSigning = null
if (xrnSigningFile.isFile()) {
    xrnSigning = new Properties()
    xrnSigningFile.withInputStream { xrnSigning.load(it) }
}
`;

const CONFIG = `signingConfigs {
        if (xrnSigning != null) {
            xrn {
                storeFile xrnSigningFile.getParentFile().toPath().resolve(xrnSigning.getProperty("storeFile")).toFile()
                storePassword xrnSigning.getProperty("storePassword")
                keyAlias xrnSigning.getProperty("keyAlias")
                keyPassword xrnSigning.getProperty("keyPassword")
            }
        }
`;

// In place of the template's `signingConfig signingConfigs.debug`. Without the key nothing is set,
// and a release build stays unsigned.
const RELEASE = `if (xrnSigning != null) {
                signingConfig signingConfigs.xrn
            }`;

const replaceOnce = (text, pattern, replacement, what) => {
  const found = text.match(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`));
  if (!found || found.length !== 1) {
    // A template that has changed shape fails the prebuild here, rather than building a release
    // signed some other way.
    throw new Error(`withXrnSigning: ${found ? "more than one" : "no"} ${what} in android/app/build.gradle`);
  }
  return text.replace(pattern, replacement);
};

// android/app/build.gradle with release builds signed by the owner's key (or left unsigned).
function applySigning(gradle) {
  if (gradle.includes(MARK)) {
    return gradle;
  }
  let out = replaceOnce(gradle, /\nandroid \{/, `\n${LOADER}\nandroid {`, "android block");
  out = replaceOnce(out, /signingConfigs \{\n/, CONFIG, "signingConfigs block");
  out = replaceOnce(
    out,
    /(\n {8}release \{[^}]*?)signingConfig signingConfigs\.debug/,
    `$1${RELEASE}`,
    "release build signed with the debug key"
  );
  return out;
}

module.exports = function withXrnSigning(config) {
  return withAppBuildGradle(config, (cfg) => {
    cfg.modResults.contents = applySigning(cfg.modResults.contents);
    return cfg;
  });
};
module.exports.applySigning = applySigning;
