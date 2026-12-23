// Holding the app's icon offers Shopping and New item: names the list of them,
// modules/xrn-launcher's res/xml/xrn_shortcuts.xml, on the activity the icon opens,
// which is where Android looks for it.
const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

const NAME = "android.app.shortcuts";

function addShortcuts(manifest) {
  const activity = AndroidConfig.Manifest.getMainActivityOrThrow(manifest);
  activity["meta-data"] = [
    ...(activity["meta-data"] || []).filter((entry) => entry.$["android:name"] !== NAME),
    { $: { "android:name": NAME, "android:resource": "@xml/xrn_shortcuts" } },
  ];
  return manifest;
}

module.exports = function withShortcuts(config) {
  return withAndroidManifest(config, (cfg) => {
    cfg.modResults = addShortcuts(cfg.modResults);
    return cfg;
  });
};
module.exports.addShortcuts = addShortcuts;
