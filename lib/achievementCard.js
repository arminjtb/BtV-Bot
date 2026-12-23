// Tarjetas PNG de logros Hanny (medalla individual y lista de /logros).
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
const SCRIPT_PATH = path.join(ROOT_DIR, "events", "generate_achievement_card.py");

function tempDir() {
  try {
    fs.accessSync("/tmp/opencode", fs.constants.W_OK);
    return "/tmp/opencode";
  } catch {
    return os.tmpdir();
  }
}

async function generateCard(data, prefix) {
  if (!fs.existsSync(SCRIPT_PATH)) throw new Error(`No se encontró ${SCRIPT_PATH}`);
  const outputPath = path.join(
    tempDir(),
    `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.png`
  );
  const payload = { ...data, outputPath };
  const pythonCmd = process.platform === "win32" ? "python" : "python3";
  await execFileAsync(pythonCmd, [SCRIPT_PATH, JSON.stringify(payload)], { timeout: 30000 });
  if (!fs.existsSync(outputPath)) throw new Error("La tarjeta de logro no se generó");
  return outputPath;
}

export function generateAchievementCard(data) {
  return generateCard({ ...data, mode: "single" }, "achievement-card");
}

export function generateLogrosCard(data) {
  return generateCard({ ...data, mode: "list" }, "logros-card");
}

export function cleanupAchievementCard(filePath) {
  if (filePath && fs.existsSync(filePath)) {
    try { fs.unlinkSync(filePath); } catch {}
  }
}

export default {
  generateAchievementCard,
  generateLogrosCard,
  cleanupAchievementCard
};
