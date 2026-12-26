// Only account-level server keys for the configured environment.
function matchesKey(key, mode) {
  return typeof key === "string" &&
    /^(?:rk|sk)_(?:test|live)_[^\s]+$/.test(key) &&
    key.split("_")[1] === mode;
}
module.exports = { matchesKey };
