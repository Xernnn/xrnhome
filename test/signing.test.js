// Release builds are signed with the owner's release key, the one the other xrn
// phone apps share, read through ../xrn-signing.properties beside the repo
// (plugins/withXrnSigning.js). They were signed with the React Native
// template's debug key, whose private half ships with every copy of the
// template: anyone could sign an update the phone would take as xrnhome's.
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = path.join(__dirname, "..");

// android/app/build.gradle as `expo prebuild` writes it, from the template this
// Expo SDK ships.
const templateGradle = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xrnhome-template-"));
  try {
    const tgz = path.join(path.dirname(require.resolve("expo/package.json")), "template.tgz");
    execFileSync("tar", ["-xzf", tgz, "-C", dir, "package/android/app/build.gradle"]);
    return fs.readFileSync(path.join(dir, "package/android/app/build.gradle"), "utf8");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

// The block `name { ... }` that starts at the first match of `opening`.
const block = (text, opening) => {
  const start = text.search(opening);
  expect(start).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = text.indexOf("{", start); i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    if (text[i] === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  throw new Error(`no end to ${opening}`);
};

describe("a release build", () => {
  const template = templateGradle();
  const signed = () => require("../plugins/withXrnSigning").applySigning(template);

  it("is signed with the owner's key, never the template's debug key", () => {
    expect(block(template, /\n {8}release \{/)).toMatch(/signingConfig signingConfigs\.debug/);
    const release = block(signed(), /\n {8}release \{/);
    expect(release).not.toMatch(/signingConfigs\.debug/);
    expect(release).toMatch(/\n {12}if \(xrnSigning != null\) \{\n {16}signingConfig signingConfigs\.xrn\n {12}\}\n/);
  });

  it("reads the key from xrn-signing.properties beside the repo, as the other apps do", () => {
    const gradle = signed();
    // rootDir is the repo's android/ folder, which prebuild makes.
    expect(gradle).toContain(
      'new File(rootDir.getAbsoluteFile().getParentFile().getParentFile(), "xrn-signing.properties")'
    );
    const xrn = block(gradle, /\n {12}xrn \{/);
    for (const field of ["storeFile", "storePassword", "keyAlias", "keyPassword"]) {
      expect(xrn).toContain(`xrnSigning.getProperty("${field}")`);
    }
    // storeFile is relative to that file's folder.
    expect(xrn).toContain("xrnSigningFile.getParentFile().toPath().resolve(");
  });

  it("leaves debug builds as they were", () => {
    const gradle = signed();
    for (const opening of [/\n {8}debug \{\n {12}signingConfig/, /\n {8}debug \{\n {12}storeFile/]) {
      expect(block(gradle, opening)).toBe(block(template, opening));
    }
  });

  it("is changed once, however often prebuild runs", () => {
    const { applySigning } = require("../plugins/withXrnSigning");
    expect(applySigning(signed())).toBe(signed());
  });

  it("stops the prebuild when the template no longer looks as expected", () => {
    const { applySigning } = require("../plugins/withXrnSigning");
    const release = block(template, /\n {8}release \{/);
    const other = template.replace(release, release.replace("signingConfigs.debug", "signingConfigs.other"));
    expect(() => applySigning(other)).toThrow(/release build signed with the debug key/);
    expect(() => applySigning(template.replace("\nandroid {", "\nandroid{"))).toThrow(/android block/);
  });

  it("goes through the plugin app.json names", () => {
    const plugins = require(path.join(root, "app.json")).expo.plugins;
    expect(plugins).toContain("./plugins/withXrnSigning");
  });
});

describe("the release script", () => {
  it("won't build without the key's properties beside the repo", () => {
    const { signingRefusals } = require("../scripts/release-guard");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xrnhome-signing-"));
    try {
      const repo = path.join(dir, "xrnhome");
      fs.mkdirSync(repo);
      expect(signingRefusals(repo).join()).toMatch(/xrn-signing\.properties/);
      fs.writeFileSync(path.join(dir, "xrn-signing.properties"), "made-up=1\n");
      expect(signingRefusals(repo)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks for them before it builds, even when forced", () => {
    const script = fs.readFileSync(path.join(root, "scripts", "release.mjs"), "utf8");
    const at = (text) => script.indexOf(text);
    expect(at("guard.signingRefusals(ROOT)")).toBeGreaterThan(-1);
    expect(at("guard.signingRefusals(ROOT)")).toBeLessThan(at('run("npx", ["expo", "prebuild"'));
    expect(script.slice(at("const unsigned"), at("const { server"))).not.toMatch(/--force/);
  });
});

// Expo SDK 58's template turns R8 on for release builds. Without keep rules
// checked on the phone, a class R8 drops or renames shows only as a crash there,
// and a build that crashes at start can't update itself again: release builds stay
// as they were until that check is made.
describe("a release build's code", () => {
  const templateProperties = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xrnhome-template-"));
    try {
      const tgz = path.join(path.dirname(require.resolve("expo/package.json")), "template.tgz");
      execFileSync("tar", ["-xzf", tgz, "-C", dir, "package/android/gradle.properties"]);
      return fs.readFileSync(path.join(dir, "package/android/gradle.properties"), "utf8");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  it("isn't shrunk by R8", () => {
    const { plugins } = require("../app.json").expo;
    const props = plugins.find((plugin) => plugin[0] === "expo-build-properties");
    expect(props?.[1]?.android?.enableMinifyInReleaseBuilds).toBe(false);
  });

  it("is told so through the setting the template reads", () => {
    expect(templateProperties()).toMatch(/^android\.enableMinifyInReleaseBuilds=/m);
    expect(templateGradle()).toMatch(/findProperty\('android\.enableMinifyInReleaseBuilds'\)/);
  });
});
