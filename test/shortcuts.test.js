// What holding the app's icon offers: Shopping and New item. Android reads it from
// files a release build merges, so this holds them to each other and to the links
// the app follows.
const fs = require("fs");
const path = require("path");

const { linkedPlace } = require("../src/utils/itemLinks");
const { addShortcuts } = require("../plugins/withShortcuts");
const { expo } = require("../app.json");

const root = path.join(__dirname, "..");
const native = path.join(root, "modules/xrn-launcher/android/src/main");
const read = (file) => fs.readFileSync(path.join(native, file), "utf8");
const all = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1]);

const list = read("res/xml/xrn_shortcuts.xml");
const activity = read("java/expo/modules/xrnlauncher/LinkActivity.kt");

it("is named on the activity the icon opens, once", () => {
  const manifest = {
    manifest: {
      application: [{ $: { "android:name": ".MainApplication" }, activity: [{ $: { "android:name": ".MainActivity" }, "intent-filter": [
        { action: [{ $: { "android:name": "android.intent.action.MAIN" } }], category: [{ $: { "android:name": "android.intent.category.LAUNCHER" } }] },
      ] }] }],
    },
  };
  const [main] = addShortcuts(addShortcuts(manifest)).manifest.application[0].activity;
  expect(main["meta-data"]).toEqual([
    { $: { "android:name": "android.app.shortcuts", "android:resource": "@xml/xrn_shortcuts" } },
  ]);
  expect(expo.plugins).toContain("./plugins/withShortcuts");
});

it("opens links the app follows, through this app's own activity", () => {
  const links = all(list, /android:data="([^"]+)"/g);
  expect(links.map((link) => linkedPlace(link)?.place)).toEqual(["shopping", "add"]);
  expect(all(list, /android:targetPackage="([^"]+)"/g)).toEqual([expo.android.package, expo.android.package]);
  const [target, same] = all(list, /android:targetClass="([^"]+)"/g);
  expect(same).toBe(target);
  expect(read("AndroidManifest.xml")).toContain(`android:name="${target}"`);
  expect(activity).toContain(`package ${target.replace(/\.LinkActivity$/, "")}\n`);
  for (const link of links) {
    expect(activity).toContain(`"${link}"`);
  }
});

it("takes a shared text to the shopping list", () => {
  const filter = read("AndroidManifest.xml").match(/<intent-filter>[\s\S]*<\/intent-filter>/)[0];
  expect(all(filter, /android:(?:name|mimeType)="([^"]+)"/g)).toEqual([
    "android.intent.action.SEND",
    "android.intent.category.DEFAULT",
    "text/plain",
  ]);
  expect(read("AndroidManifest.xml")).toContain('android:exported="true"');
  // As android.net.Uri writes it.
  const text = "Milk\n1. Eggs & ham, 100%";
  expect(linkedPlace(`xrnhome://shopping?at=1766500000000&text=${encodeURIComponent(text)}`)).toEqual({
    place: "shopping",
    at: 1766500000000,
    text,
  });
  expect(linkedPlace("xrnhome://shopping?at=1766500000000&text=%")?.text).toBe("");
});

it("has a word and a picture for each", () => {
  const strings = read("res/values/strings.xml");
  const label = (name) => new RegExp(`<string name="${name}">([^<]+)<`).exec(strings)?.[1];
  expect(all(list, /shortcutShortLabel="@string\/([^"]+)"/g).map(label)).toEqual(["Shopping", "New item"]);
  for (const icon of all(list, /android:icon="@drawable\/([^"]+)"/g)) {
    for (const folder of ["drawable", "drawable-v26"]) {
      expect(fs.existsSync(path.join(native, "res", folder, `${icon}.xml`))).toBe(true);
    }
  }
  expect(read("res/values/colors.xml")).toContain(expo.android.adaptiveIcon.backgroundColor);
});
