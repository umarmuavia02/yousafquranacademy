import { ACADEMY_KNOWLEDGE, SYSTEM_INSTRUCTIONS } from "./knowledge.js";

const ALLOWED_ORIGINS = new Set([
  "https://yousufquranacademy.com",
  "https://www.yousufquranacademy.com",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
  "http://localhost:8765",
  "http://127.0.0.1:8765",
]);

/** Override with GEMINI_MODEL secret if Google renames models again. */
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const FALLBACK_GEMINI_MODELS = [
  "gemini-3.5-flash",
  "gemini-2.0-flash-lite",
  "gemini-flash-latest",
];
const GEMINI_FETCH_MS = 22000;

function corsHeaders(origin) {
  const allow = origin && ALLOWED_ORIGINS.has(origin) ? origin : ALLOWED_ORIGINS.values().next().value;
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
  };
}

function json(body, status = 200, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(origin) },
  });
}

function sanitizeHistory(history) {
  if (!Array.isArray(history)) return [];
  return history
    .slice(-8)
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
}

function toGeminiContents(history, message) {
  const contents = history.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
  contents.push({ role: "user", parts: [{ text: message }] });
  return contents;
}

async function geminiGenerate(apiKey, model, history, message) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), GEMINI_FETCH_MS);
  let apiRes;
  try {
    apiRes = await fetch(url, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: SYSTEM_INSTRUCTIONS + ACADEMY_KNOWLEDGE }],
        },
        contents: toGeminiContents(history, message),
        generationConfig: {
          temperature: 0.25,
          maxOutputTokens: 512,
        },
      }),
    });
  } catch (e) {
    clearTimeout(tid);
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, status: 504, detail: msg, model };
  }
  clearTimeout(tid);
  const errText = apiRes.ok ? "" : await apiRes.text();
  if (!apiRes.ok) {
    return { ok: false, status: apiRes.status, detail: errText.slice(0, 400), model };
  }
  const data = await apiRes.json();
  const reply = data.candidates?.[0]?.content?.parts?.map((p) => p.text).join("").trim();
  if (!reply) {
    const block = data.candidates?.[0]?.finishReason || "no_text";
    return { ok: false, status: 502, detail: String(block), model };
  }
  return { ok: true, reply, model };
}

async function askGemini(env, history, message) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) {
    return { error: "Server missing GEMINI_API_KEY", status: 503 };
  }

  const models = [...new Set([env.GEMINI_MODEL, DEFAULT_GEMINI_MODEL, ...FALLBACK_GEMINI_MODELS].filter(Boolean))];
  let lastDetail = "";

  for (const model of models) {
    const r = await geminiGenerate(apiKey, model, history, message);
    if (r.ok) return { reply: r.reply, model: r.model };
    lastDetail = r.detail || "";
    const tryNext =
      r.status === 404 ||
      r.status === 503 ||
      r.status === 429 ||
      r.status === 504 ||
      /no longer available|not found|UNAVAILABLE|high demand|rate limit|overloaded|aborted/i.test(lastDetail);
    if (!tryNext) {
      return { error: "LLM request failed", detail: lastDetail, status: 502 };
    }
  }

  return { error: "LLM request failed", detail: lastDetail || "No Gemini model available", status: 502 };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (request.method !== "POST") {
      return json({ error: "POST only" }, 405, origin);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid JSON" }, 400, origin);
    }

    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message || message.length > 500) {
      return json({ error: "Message required (max 500 chars)" }, 400, origin);
    }

    const history = sanitizeHistory(body.history);
    const result = await askGemini(env, history, message);

    if (result.error) {
      return json(
        { error: result.error, detail: result.detail },
        result.status || 502,
        origin,
      );
    }

    return json({ reply: result.reply, model: result.model }, 200, origin);
  },
};