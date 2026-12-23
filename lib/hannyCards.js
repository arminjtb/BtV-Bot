// Tarjetas Hanny para rankings y listas (imágenes adjuntas, sin embed).
import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import fs from "fs";
import os from "os";
import crypto from "crypto";
import { fileURLToPath } from "url";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.join(__dirname, "..", "events", "generate_hanny_card.py");

function tempDir() {
  try {
    fs.accessSync("/tmp/opencode", fs.constants.W_OK);
    return "/tmp/opencode";
  } catch {
    return os.tmpdir();
  }
}

export const HANNY_COLORS = Object.freeze({
  honey: "#C99A2E",
  honeyDark: "#A67A20",
  plum: "#8E3B46"
});

export async function generateHannyCard(kind, data = {}) {
  if (!fs.existsSync(SCRIPT_PATH)) throw new Error(`No se encontró ${SCRIPT_PATH}`);
  const outputPath = path.join(
    tempDir(),
    `hanny-${kind}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.png`
  );
  const payload = {
    kind,
    accent: HANNY_COLORS.honey,
    sideAccent: HANNY_COLORS.plum,
    ...data,
    outputPath
  };
  const pythonCmd = process.platform === "win32" ? "python" : "python3";
  await execFileAsync(pythonCmd, [SCRIPT_PATH, JSON.stringify(payload)], { timeout: 30000 });
  if (!fs.existsSync(outputPath)) throw new Error("La tarjeta no se generó");
  return outputPath;
}

export function cleanupHannyCard(filePath) {
  if (filePath && fs.existsSync(filePath)) {
    try { fs.unlinkSync(filePath); } catch {}
  }
}

export default { HANNY_COLORS, generateHannyCard, cleanupHannyCard };
