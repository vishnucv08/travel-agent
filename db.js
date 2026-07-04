import fs from "node:fs";
import path from "node:path";

const DATA_DIR = path.join(process.cwd(), "data", "sessions");
fs.mkdirSync(DATA_DIR, { recursive: true });

const SAFE_ID = /^[a-zA-Z0-9_-]{1,128}$/;

function sessionFilePath(sessionId) {
  if (!SAFE_ID.test(sessionId)) {
    throw new Error("Invalid sessionId format");
  }
  return path.join(DATA_DIR, `${sessionId}.json`);
}

export function loadSession(sessionId) {
  const filePath = sessionFilePath(sessionId);
  if (!fs.existsSync(filePath)) {
    return { messages: [], lastActive: Date.now() };
  }
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.messages)) throw new Error("corrupt session file");
    return parsed;
  } catch (err) {
    console.error(`[db] Failed to load session ${sessionId}, resetting:`, err.message);
    try {
      fs.renameSync(filePath, `${filePath}.bak`);
    } catch {}
    return { messages: [], lastActive: Date.now() };
  }
}

export function saveSession(sessionId, session) {
  const filePath = sessionFilePath(sessionId);
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(session), "utf-8");
  fs.renameSync(tmpPath, filePath);
}

export function deleteSession(sessionId) {
  const filePath = sessionFilePath(sessionId);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
}

export function listSessionIds() {
  return fs.readdirSync(DATA_DIR).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, ""));
}

export function pruneExpiredSessions(ttlMs) {
  const now = Date.now();
  let pruned = 0;
  for (const id of listSessionIds()) {
    try {
      const session = loadSession(id);
      if (now - session.lastActive > ttlMs) {
        deleteSession(id);
        pruned++;
      }
    } catch {}
  }
  return pruned;
}
