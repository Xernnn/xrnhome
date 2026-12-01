// What the phone app lets leave the phone without being asked.
const path = require("path");
const { AndroidConfig } = require("expo/config-plugins");

const { expo } = require(path.join(__dirname, "..", "app.json"));

// The manifest `expo prebuild` writes, as far as backups go.
const builtManifest = () =>
  AndroidConfig.AllowBackup.setAllowBackup(expo, {
    manifest: { application: [{ $: { "android:name": ".MainApplication" } }] },
  });

describe("Android's own backup", () => {
  // With allowBackup on (Expo's default), Android's Auto Backup copies the app's
  // data, the items, their notes and photos, to the phone's cloud account. The
  // home server keeps the copies, and every other xrn phone app turns it off.
  it("doesn't take the items", () => {
    expect(AndroidConfig.AllowBackup.getAllowBackup(expo)).toBe(false);
    expect(AndroidConfig.AllowBackup.getAllowBackupFromManifest(builtManifest())).toBe(false);
  });
});
