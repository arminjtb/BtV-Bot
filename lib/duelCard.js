// Tarjeta PNG del perfil de duelos (/duelo estado).
import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import fs from "fs";
import os from "os";
import crypto from "crypto";
import { fileURLToPath } from "url";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.join(__dirname, "..");
const SCRIPT_PATH = path.join(ROOT_DIR, "events", "generate_duel_card.py");

// Paleta temática por nivel de Hanny (hex).
export const DUEL_ACCENTS = Object.freeze({
  0: { accent: "#8C7B6B", accent2: "#6B5B4D" },
  1: { accent: "#D9A23B", accent2: "#B27A1F" },
  2: { accent: "#5E9B6E", accent2: "#3F7A52" },
  3: { accent: "#4A82A6", accent2: "#2F6385" },
  4: { accent: "#B8514B", accent2: "#933A35" },
  5: { accent: "#4A4152", accent2: "#2E2836" },
  6: { accent: "#8E3B46", accent2: "#702832" },
  7: { accent: "#3E8E9E", accent2: "#2B6F7C" },
  8: { accent: "#C99A2E", accent2: "#A67A20" },
  9: { accent: "#B8862B", accent2: "#7A5A1E" }
});

export function accentForLevel(level) {
  const n = Math.max(0, Math.min(9, Math.trunc(Number(level) || 0)));
  return DUEL_ACCENTS[n];
}

export function accentColorInt(level) {
  return parseInt(accentForLevel(level).accent.slice(1), 16);
}

function tempDir() {
  const preferred = "/tmp/opencode";
  try {
    fs.accessSync(preferred, fs.constants.W_OK);
    return preferred;
  } catch {
    return os.tmpdir();
  }
}

export async function generateDuelCard(data) {
  if (!fs.existsSync(SCRIPT_PATH)) {
    throw new Error(`No se encontró ${SCRIPT_PATH}`);
  }
  const outputPath = path.join(
    tempDir(),
    `duel-card-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.png`
  );
  const payload = { ...data, outputPath };
  const pythonCmd = process.platform === "win32" ? "python" : "python3";
  await execFileAsync(pythonCmd, [SCRIPT_PATH, JSON.stringify(payload)], { timeout: 25000 });
  if (!fs.existsSync(outputPath)) throw new Error("La tarjeta no se generó");
  return outputPath;
}

// Tarjeta de resultado de duelo ranked (ganador / perdedor).
const RESULT_SCRIPT_PATH = path.join(ROOT_DIR, "events", "generate_duel_result_card.py");

export async function generateDuelResultCard(data) {
  if (!fs.existsSync(RESULT_SCRIPT_PATH)) {
    throw new Error(`No se encontró ${RESULT_SCRIPT_PATH}`);
  }
  const outputPath = path.join(
    tempDir(),
    `duel-result-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.png`
  );
  const payload = { ...data, outputPath };
  const pythonCmd = process.platform === "win32" ? "python" : "python3";
  await execFileAsync(pythonCmd, [RESULT_SCRIPT_PATH, JSON.stringify(payload)], { timeout: 30000 });
  if (!fs.existsSync(outputPath)) throw new Error("La tarjeta de resultado no se generó");
  return outputPath;
}

export function cleanupDuelCard(filePath) {
  if (filePath && fs.existsSync(filePath)) {
    try { fs.unlinkSync(filePath); } catch {}
  }
}

export default { DUEL_ACCENTS, accentForLevel, accentColorInt, generateDuelCard, generateDuelResultCard, cleanupDuelCard };
