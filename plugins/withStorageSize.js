// How big AsyncStorage's database may grow. Its own limit is 6 MB, and past it every save fails; the
// database holds the items and the copies of them kept beside (src/utils/storage.js, sync.js), each a
// moment twice while a new one is written (src/utils/rows.js). The server takes a list of 8 MB at most.
const { withGradleProperties } = require("expo/config-plugins");

const KEY = "AsyncStorage_db_size_in_MB";
const MB = 64;

const setStorageSize = (properties) => [
  ...properties.filter((entry) => entry.type !== "property" || entry.key !== KEY),
  { type: "property", key: KEY, value: String(MB) },
];

module.exports = (config) =>
  withGradleProperties(config, (cfg) => {
    cfg.modResults = setStorageSize(cfg.modResults);
    return cfg;
  });
module.exports.setStorageSize = setStorageSize;
module.exports.MB = MB;
