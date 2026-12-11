// Publishes a build of the app to the home server, which the installed app updates itself from:
//
//   node scripts/release.mjs          the phone app
//   node scripts/release.mjs --web    the laptop version
//
// Either is only made from master with nothing left uncommitted (--force makes one anyway): what's
// built is what the folder holds. The phone only takes a build newer than the one it has, so when
// the server already has app.json's android.versionCode (or a later one), it's bumped first; bump
// it in a commit of its own beforehand to keep the tree clean. Then the native project is
// regenerated (expo prebuild, android/ is not in git), Gradle builds the release APK, and it goes
// up with an app.json that names it. The installed app looks every few hours, or at once from
// Settings → Check for updates. The APK is signed with the owner's release key, which the other
// xrn phone apps share, read through ../xrn-signing.properties beside the repo
// (plugins/withXrnSigning.js); without that file nothing is built.
//
// Reads ~/.config/xrnhome/release.json:
//   { "server": "https://<host>/xrnhome", "ssh": ["<ssh-host>", "<another way in>"],
//     "signer": "<SHA-256 of the release key's certificate, which the installed app has>" }
// and uses the first ssh host that answers. The address never enters the repo. Android installs
// an update only if it's signed with the same key as the installed app, so a build signed any
// other way, or whose signer can't be read, stops here instead of failing on the phone.
import { readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { execFileSync, spawnSync } from "child_process";
import { createHash } from "crypto";
import guard from "./release-guard.js";

const ROOT = new URL("..", import.meta.url).pathname;
const APP_JSON = join(ROOT, "app.json");
const PACKAGE_JSON = join(ROOT, "package.json");
const ANDROID = join(ROOT, "android");
const APK_DIR = join(ANDROID, "app", "build", "outputs", "apk", "release");
const CONFIG = join(homedir(), ".config", "xrnhome", "release.json");
const REMOTE_DIR = "xrnhome-sync/data/update"; // the sync server's --data, from the ssh login's home
const WEB_DIR = "xrnhome-sync/data/web";
const WEB_BUILD = join(ROOT, "dist");

const flags = process.argv.slice(2);
if (flags.some((flag) => flag !== "--web" && flag !== "--force")) {
  console.error("usage: node scripts/release.mjs [--web] [--force]");
  process.exit(2);
}
const refusals = guard.treeRefusals(ROOT);
if (refusals.length && !flags.includes("--force")) {
  console.error(`Not released: ${refusals.join("\n")}\n(--force releases this tree anyway)`);
  process.exit(1);
}
// Not even --force builds an APK the key can't sign: no phone would install it.
const unsigned = flags.includes("--web") ? [] : guard.signingRefusals(ROOT);
if (unsigned.length) {
  console.error(`Not released: ${unsigned.join("\n")}`);
  process.exit(1);
}

const { server, host, signer } = readConfig();
const ssh = (command, input) =>
  execFileSync("ssh", ["-o", "BatchMode=yes", host, command], {
    input,
    maxBuffer: 1 << 30,
    stdio: [input ? "pipe" : "ignore", "pipe", "inherit"],
  });
// Written beside its final name and moved into place, so nothing ever reads a half-written file.
const put = (name, data) =>
  ssh(`cat > ${REMOTE_DIR}/${name}.part && mv ${REMOTE_DIR}/${name}.part ${REMOTE_DIR}/${name}`, data);
ssh(`mkdir -p ${REMOTE_DIR}`);

if (flags.includes("--web")) {
  publishWeb();
  process.exit(0);
}
const pinned = guard.pinnedSigner({ signer }, CONFIG);

// app.json needs the login over https; ssh doesn't.
const liveText = ssh(`cat ${REMOTE_DIR}/app.json 2>/dev/null || true`).toString().trim();
const live = liveText ? JSON.parse(liveText) : null;
const appJson = JSON.parse(readFileSync(APP_JSON, "utf8"));
let versionCode = Number(appJson.expo.android.versionCode) || 1;
if (live && live.versionCode >= versionCode) {
  versionCode = live.versionCode + 1;
  appJson.expo.android.versionCode = versionCode;
  writeFileSync(APP_JSON, JSON.stringify(appJson, null, 2) + "\n");
  console.log(`the server already has build ${live.versionCode}: app.json is now versionCode ${versionCode}`);
}

// From nothing, because prebuild keeps what it finds in android/: a manifest patched for a test
// build would otherwise reach the phone. It also rewrites package.json's scripts for a native
// project; this repo keeps Expo's.
rmSync(ANDROID, { recursive: true, force: true });
const packageJson = readFileSync(PACKAGE_JSON, "utf8");
try {
  run("npx", ["expo", "prebuild", "--platform", "android", "--no-install"], ROOT);
} finally {
  writeFileSync(PACKAGE_JSON, packageJson);
}
// Without the daemons Gradle and Kotlin would leave running: after a release they held gigabytes
// for hours, waiting for a next build that starts from nothing anyway.
run(
  "./gradlew",
  [
    "--no-daemon",
    "-Pkotlin.compiler.execution.strategy=in-process",
    "assembleRelease",
    "-PreactNativeArchitectures=arm64-v8a",
  ],
  ANDROID
);

const [built] = JSON.parse(readFileSync(join(APK_DIR, "output-metadata.json"), "utf8")).elements;
if (built.versionCode !== versionCode) {
  throw new Error(`built versionCode ${built.versionCode}, expected ${versionCode}`);
}
const apkPath = join(APK_DIR, built.outputFile);
const apk = readFileSync(apkPath);
const cert = signerOf(apkPath);
guard.checkSigner(cert, pinned);
const name = `xrnhome-${versionCode}.apk`;
const info = {
  versionCode,
  versionName: built.versionName,
  apk: name,
  size: apk.length,
  sha256: createHash("sha256").update(apk).digest("hex"),
  md5: createHash("md5").update(apk).digest("hex"),
};
console.log(`${name}: ${(apk.length / 1048576).toFixed(1)} MB, version ${built.versionName} (${versionCode})`);
console.log(`signed by ${cert}`);

// The APK first and app.json last, so the phone never hears of a file that isn't there.
put(name, apk);
ssh(`cd ${REMOTE_DIR} && cp -f ${name} xrnhome.apk.part && mv xrnhome.apk.part xrnhome.apk`);
put("app.json", Buffer.from(JSON.stringify(info, null, 2) + "\n"));
ssh(`cd ${REMOTE_DIR} && for f in xrnhome-*.apk; do [ "$f" = ${name} ] || rm -f "$f"; done`);

// Without the login it must say 401: proof the route is there and guarded.
const res = await fetch(`${server}/update/app.json`, { cache: "no-store" });
if (res.status !== 401) {
  throw new Error(`${server}/update/app.json answered ${res.status} without the login, not 401: is xrnhome-sync running behind ${server}?`);
}
console.log(`published build ${versionCode}. The app finds it within a few hours, or at once from
Settings → Check for updates. A phone without the app: ${server}/update/xrnhome.apk (with the sync login)`);

// The laptop version needs no version number: the page is always the latest, and it takes the
// same server copy the phone does. The new files go up beside the old ones and swap in with two
// moves, so a page being opened meanwhile gets one or the other, whole.
function publishWeb() {
  rmSync(WEB_BUILD, { recursive: true, force: true });
  run("npx", ["expo", "export", "--platform", "web", "--output-dir", WEB_BUILD], ROOT, { XRNHOME_WEB: "1" });
  const files = execFileSync("tar", ["-C", WEB_BUILD, "-cz", "."], { maxBuffer: 1 << 30 });
  rmSync(WEB_BUILD, { recursive: true, force: true }); // app.json bundles everything it finds
  ssh(
    `rm -rf ${WEB_DIR}.new ${WEB_DIR}.old && mkdir -p ${WEB_DIR}.new && tar -xz -C ${WEB_DIR}.new && ` +
      `{ [ ! -e ${WEB_DIR} ] || mv ${WEB_DIR} ${WEB_DIR}.old; } && mv ${WEB_DIR}.new ${WEB_DIR} && rm -rf ${WEB_DIR}.old`,
    files
  );
  console.log(`published the laptop version: ${server}/`);
}

function readConfig() {
  if (!existsSync(CONFIG)) {
    console.error(`No ${CONFIG}. Create it with the sync server's public address, its ssh host and the
installed app's signing certificate (apksigner verify --print-certs):
  { "server": "https://<host>/xrnhome", "ssh": ["<ssh-host>"], "signer": "<SHA-256>" }`);
    process.exit(1);
  }
  const config = JSON.parse(readFileSync(CONFIG, "utf8"));
  const server = String(config.server || "").replace(/\/+$/, "");
  const hosts = [config.ssh].flat().filter(Boolean);
  if (!/^https:\/\/[^/]+/.test(server) || !hosts.length) {
    throw new Error(`${CONFIG} needs "server" (https://…) and "ssh"`);
  }
  const host = hosts.find(
    (h) => spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", h, "true"]).status === 0
  );
  if (!host) throw new Error(`none of ${hosts.join(", ")} answers over ssh`);
  return { server, host, signer: config.signer };
}

function run(command, args, cwd, env) {
  const r = spawnSync(command, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${command} ${args.join(" ")} failed`);
}

// The signing certificate's SHA-256 (hex, no colons), from the SDK's apksigner; null without one.
function signerOf(file) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk || !existsSync(join(sdk, "build-tools"))) return null;
  const [newest] = readdirSync(join(sdk, "build-tools")).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  const apksigner = join(sdk, "build-tools", newest, "apksigner");
  if (!existsSync(apksigner)) return null;
  const out = execFileSync(apksigner, ["verify", "--print-certs", file]).toString();
  const m = /certificate SHA-256 digest: ([0-9a-f]+)/.exec(out);
  return m ? m[1] : null;
}
