import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { flightToolSchema, searchFlights } from "./tools/flights.js";
import { hotelToolSchema, searchHotels } from "./tools/hotels.js";
import { compareDestinationsToolSchema, compareDestinations } from "./tools/compareDestinations.js";
import { loadSession, saveSession, deleteSession, pruneExpiredSessions, listSessionIds } from "./db.js";

function loadEnvFile(path = ".env") {
  if (!fs.existsSync(path)) return;
  const content = fs.readFileSync(path, "utf-8");
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const value = trimmed.slice(eqIdx + 1).trim();
    if (!process.env[key]) process.env[key] = value;
  }
}
loadEnvFile();

const CONFIG = {
  port: parseInt(process.env.PORT || "3000", 10),
  apiKey: process.env.ANTHROPIC_API_KEY,
  rateLimitMax: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || "20", 10),
  rateLimitWindowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MINUTES || "15", 10) * 60 * 1000,
  toolTimeoutMs: 8000,
  sessionTtlMs: 60 * 60 * 1000,
};

if (!CONFIG.apiKey) {
  console.error("[fatal] ANTHROPIC_API_KEY is not set. Copy .env.example to .env and fill it in.");
  process.exit(1);
}

function log(level, requestId, message, extra = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, requestId, message, ...extra }));
}

const app = express();
app.use(express.json({ limit: "50kb" }));
app.use(express.static("public"));

const client = new Anthropic({ apiKey: CONFIG.apiKey });

const TOOLS = [flightToolSchema, hotelToolSchema, compareDestinationsToolSchema];
const TOOL_IMPL = {
  search_flights: searchFlights,
  search_hotels: searchHotels,
  compare_destinations: compareDestinations,
};

const SYSTEM_PROMPT = `You are a travel planning agent having an ongoing conversation with a user.
You have three tools:
- search_flights: search flights for ONE specific origin/destination pair
- search_hotels: search hotels for ONE specific city
- compare_destinations: compare MULTIPLE candidate destinations at once against shared constraints

Tool selection rules:
- Single committed destination -> search_flights / search_hotels.
- Multiple candidate destinations, or "where should I go" style questions -> compare_destinations.

General rules:
- Always search before recommending, never invent prices or options.
- If a tool result contains an error field, acknowledge that specific search failed, continue using whatever data did succeed, and suggest the user retry the failed part.
- Remember details already given earlier in the conversation.
- If required info is missing, ask a single clarifying question.
- Keep responses concise, conversational, and in markdown.`;

const rateLimitBuckets = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  const bucket = rateLimitBuckets.get(ip);
  if (!bucket || now - bucket.windowStart > CONFIG.rateLimitWindowMs) {
    rateLimitBuckets.set(ip, { count: 1, windowStart: now });
    return { allowed: true };
  }
  if (bucket.count >= CONFIG.rateLimitMax) {
    return { allowed: false, retryAfterMs: CONFIG.rateLimitWindowMs - (now - bucket.windowStart) };
  }
  bucket.count += 1;
  return { allowed: true };
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, bucket] of rateLimitBuckets.entries()) {
    if (now - bucket.windowStart > CONFIG.rateLimitWindowMs) rateLimitBuckets.delete(ip);
  }
}, 60 * 1000).unref();

setInterval(() => {
  try {
    const pruned = pruneExpiredSessions(CONFIG.sessionTtlMs);
    if (pruned > 0) log("info", "cleanup", "sessions_pruned", { pruned });
  } catch (err) {
    log("error", "cleanup", "session_prune_failed", { error: err.message });
  }
}, 5 * 60 * 1000).unref();

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ]);
}

async function callClaudeWithRetry(params, requestId, maxRetries = 2) {
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await client.messages.create(params);
    } catch (err) {
      lastErr = err;
      const status = err.status;
      const isRetryable = status === 429 || status === 500 || status === 502 || status === 503 || status === 529;
      if (!isRetryable || attempt === maxRetries) throw err;
      const backoffMs = 500 * Math.pow(2, attempt);
      log("warn", requestId, "Claude API call failed, retrying", { attempt, status, backoffMs });
      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }
  throw lastErr;
}

async function runTurn(messages, userMessage, requestId) {
  messages.push({ role: "user", content: userMessage });
  const toolCallLog = [];
  const maxToolRounds = 6;

  for (let round = 0; round < maxToolRounds; round++) {
    const response = await callClaudeWithRetry(
      { model: "claude-sonnet-4-6", max_tokens: 2500, system: SYSTEM_PROMPT, tools: TOOLS, messages },
      requestId
    );
    messages.push({ role: "assistant", content: response.content });
    const toolUseBlocks = response.content.filter((b) => b.type === "tool_use");

    if (toolUseBlocks.length === 0) {
      const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
      return { text, toolCallLog };
    }

    const toolResults = [];
    for (const block of toolUseBlocks) {
      toolCallLog.push({ name: block.name, input: block.input });
      log("info", requestId, "tool_call", { name: block.name, input: block.input });
      const impl = TOOL_IMPL[block.name];
      let resultContent;
      try {
        const result = await withTimeout(impl(block.input), CONFIG.toolTimeoutMs, block.name);
        resultContent = JSON.stringify(result);
      } catch (err) {
        log("error", requestId, "tool_call_failed", { name: block.name, error: err.message });
        resultContent = JSON.stringify({ error: `${block.name} failed: ${err.message}. Inform the user this specific search did not work and suggest retrying.` });
      }
      toolResults.push({ type: "tool_result", tool_use_id: block.id, content: resultContent });
    }
    messages.push({ role: "user", content: toolResults });
  }
  return { text: "I was not able to finish gathering all the information, could you narrow down your request a bit?", toolCallLog };
}

const SAFE_SESSION_ID = /^[a-zA-Z0-9_-]{1,128}$/;

function validateChatBody(body) {
  if (!body || typeof body !== "object") return "Request body must be JSON.";
  if (!body.sessionId || typeof body.sessionId !== "string") return "sessionId is required and must be a string.";
  if (!SAFE_SESSION_ID.test(body.sessionId)) return "sessionId must be alphanumeric (with - or _), max 128 characters.";
  if (!body.message || typeof body.message !== "string") return "message is required and must be a string.";
  if (body.message.length > 2000) return "message is too long (max 2000 characters).";
  return null;
}

app.post("/api/chat", async (req, res) => {
  const requestId = crypto.randomUUID();
  const ip = req.ip || req.socket.remoteAddress || "unknown";

  const rateLimit = checkRateLimit(ip);
  if (!rateLimit.allowed) {
    log("warn", requestId, "rate_limited", { ip });
    return res.status(429).json({ error: "Too many requests. Please wait a moment before trying again.", retryAfterMs: rateLimit.retryAfterMs });
  }

  const validationError = validateChatBody(req.body);
  if (validationError) {
    log("warn", requestId, "validation_failed", { error: validationError });
    return res.status(400).json({ error: validationError });
  }

  const { sessionId, message } = req.body;
  log("info", requestId, "chat_request_received", { sessionId, ip });

  try {
    const session = loadSession(sessionId);
    const { text, toolCallLog } = await runTurn(session.messages, message, requestId);
    session.lastActive = Date.now();
    saveSession(sessionId, session);
    log("info", requestId, "chat_request_completed", { toolCallCount: toolCallLog.length });
    res.json({ reply: text, toolCalls: toolCallLog, requestId });
  } catch (err) {
    const status = err.status || 500;
    log("error", requestId, "chat_request_failed", { status, error: err.message });
    let userMessage = "Something went wrong. Please try again.";
    if (status === 401) userMessage = "Server configuration error (invalid API key). Contact the site owner.";
    if (status === 400 && /credit/i.test(err.message)) userMessage = "The service is temporarily unavailable (billing issue on our end). Please try again later.";
    if (status === 429) userMessage = "The service is busy right now. Please try again in a moment.";
    res.status(status >= 400 && status < 600 ? status : 500).json({ error: userMessage, requestId });
  }
});

app.post("/api/reset", (req, res) => {
  const { sessionId } = req.body || {};
  if (sessionId && SAFE_SESSION_ID.test(sessionId)) deleteSession(sessionId);
  res.json({ ok: true });
});

app.get("/api/health", (req, res) => {
  let activeSessions = 0;
  try { activeSessions = listSessionIds().length; } catch {}
  res.json({ status: "ok", activeSessions, uptime_seconds: Math.floor(process.uptime()) });
});

app.use((err, req, res, next) => {
  log("error", "unhandled", "express_error", { error: err.message });
  res.status(400).json({ error: "Invalid request." });
});

app.listen(CONFIG.port, () => {
  console.log(`Travel agent server running at http://localhost:${CONFIG.port}`);
  console.log(`Rate limit: ${CONFIG.rateLimitMax} requests / ${CONFIG.rateLimitWindowMs / 60000} min per IP`);
});
