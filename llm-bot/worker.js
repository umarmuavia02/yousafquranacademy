import { ACADEMY_KNOWLEDGE, SYSTEM_INSTRUCTIONS } from "./knowledge.js";

const ALLOWED_ORIGINS = new Set([
  "https://yousufquranacademy.com",
  "https://www.yousufquranacademy.com",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
  "http://localhost:8765",
  "http://127.0.0.1:8765",
]);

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

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (request.method !== "POST") {
      return json({ error: "POST only" }, 405, origin);
    }

    if (!env.OPENAI_API_KEY) {
      return json({ error: "Server missing OPENAI_API_KEY" }, 503, origin);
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
    const model = env.OPENAI_MODEL || "gpt-4o-mini";

    const apiRes = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.25,
        max_tokens: 500,
        messages: [
          { role: "system", content: SYSTEM_INSTRUCTIONS + ACADEMY_KNOWLEDGE },
          ...history,
          { role: "user", content: message },
        ],
      }),
    });

    if (!apiRes.ok) {
      const errText = await apiRes.text();
      return json({ error: "LLM request failed", detail: errText.slice(0, 200) }, 502, origin);
    }

    const data = await apiRes.json();
    const reply = data.choices?.[0]?.message?.content?.trim();
    if (!reply) {
      return json({ error: "Empty model response" }, 502, origin);
    }

    return json({ reply, model }, 200, origin);
  },
};