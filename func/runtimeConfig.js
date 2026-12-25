const fs = require("fs");
const path = require("path");

const CONFIG_PATH = path.resolve(__dirname, "..", "config.json");

function loadRuntimeConfig(configPath = CONFIG_PATH) {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  }
  catch {
    return {};
  }
}

function toEnvString(value) {
  if (Array.isArray(value)) {
    return value.map(item => String(item).trim()).filter(Boolean).join(",");
  }
  if (typeof value === "string" || typeof value === "number") {
    return String(value).trim();
  }
  return "";
}

function getSettingsFromConfig(config = {}) {
  config = config && typeof config === "object" ? config : {};
  const runtime = config.runtime || {};
  const dashboard = config.dashBoard || {};
  const database = config.database || {};
  const commandStoreUploadKey = config.cmdStoreUploadKey || config.cmdStore?.uploadKey || runtime.cmdStoreUploadKey;
  return {
    PORT: dashboard.port,
    DASHBOARD_PANEL_PASSWORD: dashboard.adminKey,
    SESSION_SECRET: dashboard.sessionSecret,
    FACEBOOK_GRAPH_ACCESS_TOKEN: runtime.facebookGraphAccessToken,
    OPENWEATHER_API_KEY: runtime.openWeatherApiKey,
    KIDNAP_PROTECTED_USER_IDS: runtime.kidnapProtectedUserIds,
    CMD_STORE_UPLOAD_KEY: commandStoreUploadKey,
    MONGODB_URI: database.uriMongodb
  };
}

function getRuntimeSetting(name, fallback = "") {
  const envValue = process.env[name];
  if (typeof envValue === "string" && envValue.trim()) return envValue;

  const config = global.GoatBot?.config || loadRuntimeConfig();
  const normalized = toEnvString(getSettingsFromConfig(config)[name]);
  return normalized || fallback;
}

function applyRuntimeConfigToEnv(config = loadRuntimeConfig()) {
  const settings = getSettingsFromConfig(config);

  for (const [name, value] of Object.entries(settings)) {
    if (process.env[name] && process.env[name].trim()) continue;
    const normalized = toEnvString(value);
    if (normalized) process.env[name] = normalized;
  }

  return config;
}

module.exports = { loadRuntimeConfig, getRuntimeSetting, applyRuntimeConfigToEnv };
