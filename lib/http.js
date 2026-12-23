const axios = require("axios");
const config = require("./config.js");

// Instancia compartida para todas las llamadas HTTP del bot: timeout, límites y
// número máximo de redirecciones explícitos (evita requests colgados o infinitos).
const http = axios.create({
  timeout: config.HTTP_TIMEOUT_MS,
  maxRedirects: config.HTTP_MAX_REDIRECTS,
  maxContentLength: 50 * 1024 * 1024,
  maxBodyLength: 10 * 1024 * 1024,
  headers: { "User-Agent": "BtV-Bot/1.0" }
});

module.exports = http;
