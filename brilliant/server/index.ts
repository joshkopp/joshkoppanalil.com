// Brilliant Response: Supabase Edge Function "brilliant".
// Reads a texting screenshot (or a transcript) and writes replies you can send.
//
// Providers, in order:
//   1. Groq (free key, reads the screenshot itself). Set the secret GROQ_API_KEY.
//   2. Josh's Cloudflare Worker (jk-flashcards-ai). Text only, so the page reads the
//      screenshot in the browser first and sends the transcript. Needs the access code.
//
// Optional secrets: GROQ_VISION_MODELS / GROQ_TEXT_MODELS (comma lists), CF_AI_URL.

const ALLOWED = [
  "https://joshkoppanalil.com",
  "https://www.joshkoppanalil.com",
  "https://joshkopp.github.io",
];
const isAllowed = (o: string) =>
  ALLOWED.includes(o) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);

const VISION_MODELS = (Deno.env.get("GROQ_VISION_MODELS") ||
  "qwen/qwen3.8-27b,meta-models/muse-spark-open,meta-llama/llama-4-scout-17b-16e-instruct")
  .split(",").map((s) => s.trim()).filter(Boolean);
const TEXT_MODELS = (Deno.env.get("GROQ_TEXT_MODELS") ||
  "qwen/qwen3.8-27b,openai/gpt-oss-120b,llama-3.3-70b-versatile")
  .split(",").map((s) => s.trim()).filter(Boolean);
const CF_AI_URL = Deno.env.get("CF_AI_URL") || "https://jk-flashcards-ai.josh-koppanalil.workers.dev";

const LENGTHS: Record<string, string> = {
  tiny: "Tiny: 1 to 6 words. Think 'haha bet' or 'omw'.",
  short: "Short: one sentence, at most about 15 words.",
  medium: "Medium: 2 or 3 sentences, at most about 40 words.",
  long: "Long: a real paragraph, 4 to 6 sentences.",
};

const VIBES: Record<string, string> = {
  chill: "chill and low-key, unbothered",
  funny: "funny, with a real joke or witty angle, not corny",
  smooth: "smooth and a little flirty, confident, never creepy",
  sweet: "warm and sweet",
  hype: "hyped and excited, high energy",
  sincere: "sincere and thoughtful",
  savage: "a playful roast, quick and witty, teasing but never actually cruel",
  sorry: "a genuine apology that owns it without groveling",
  no: "a polite but clear no, kind and not wishy-washy",
  formal: "polite and professional, like texting a teacher, coach or boss",
};

const SYSTEM = `You write text-message replies for the user. You are given a conversation from a screenshot or transcript.
"me" is the user (the right-hand bubbles, usually blue or green). "them" is the other person (the left-hand bubbles, usually gray).

Write replies the user can send exactly as written, answering the latest message(s) from "them".

How the replies must sound:
- Like a real person texting, not an assistant. No "I hope this finds you well", no "Absolutely!", no em dashes, no hashtags.
- Match how this conversation is typed (lowercase, punctuation, slang, emoji use) unless the vibe says formal.
- Emoji only if they fit the conversation; at most one per reply.
- Never invent specific facts about the user (times, places, names, excuses) unless the user's note gives them. Keep it general if you don't know.
- Each reply takes a clearly different angle. Give each a 1-3 word label for that angle.
- Never write threats, slurs, harassment, or sexual content. If the vibe is "savage", keep it playful.

Reply with JSON only, no other text, in this shape:
{"convo":[{"who":"them","text":"..."},{"who":"me","text":"..."}],"read":"what they're saying or asking, in under 15 words","replies":[{"label":"...","text":"..."}]}
"convo" is the conversation as you read it, oldest first, skipping timestamps, names, and phone UI. If you were given a transcript, copy it.`;

type Turn = { who: "them" | "me"; text: string };

function buildAsk(b: any): string {
  const len = LENGTHS[b.length] || LENGTHS.short;
  const vibe = VIBES[b.vibe] || String(b.vibe || "").slice(0, 60) || "natural";
  const n = Math.min(Math.max(Number(b.count) || 3, 1), 4);
  const lines = [
    `Write ${n} replies.`,
    `Length: ${len}`,
    `Vibe: ${vibe}.`,
  ];
  if (b.note) lines.push(`User's note on what to say: ${String(b.note).slice(0, 300)}`);
  if (b.tweak) lines.push(`Adjust from last time: ${String(b.tweak).slice(0, 120)}.`);
  if (Array.isArray(b.prev) && b.prev.length) {
    lines.push(`Don't repeat these earlier replies:\n${b.prev.slice(0, 8).map((p: string) => "- " + String(p).slice(0, 300)).join("\n")}`);
  }
  return lines.join("\n");
}

function transcript(convo: Turn[]): string {
  return convo.map((t) => `${t.who === "me" ? "me" : "them"}: ${t.text}`).join("\n");
}

function parseJSON(raw: string): any {
  const s = raw.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/```json|```/g, "");
  const a = s.indexOf("{"), z = s.lastIndexOf("}");
  if (a < 0 || z < a) throw new Error("no json");
  return JSON.parse(s.slice(a, z + 1));
}

function clean(out: any, fallbackConvo: Turn[] | null) {
  const replies = (Array.isArray(out?.replies) ? out.replies : [])
    .map((r: any) => (typeof r === "string" ? { label: "", text: r } : r))
    .filter((r: any) => r && typeof r.text === "string" && r.text.trim())
    .map((r: any) => ({
      label: String(r.label || "").slice(0, 30),
      text: String(r.text).trim().replace(/^["“]|["”]$/g, "").replace(/\s*—\s*/g, ", ").slice(0, 900),
    }));
  let convo: Turn[] = fallbackConvo || [];
  if (!fallbackConvo && Array.isArray(out?.convo)) {
    convo = out.convo
      .filter((t: any) => t && typeof t.text === "string" && t.text.trim())
      .map((t: any) => ({ who: t.who === "me" ? "me" : "them", text: String(t.text).slice(0, 1000) }))
      .slice(0, 60);
  }
  return { convo, read: String(out?.read || "").slice(0, 160), replies };
}

async function groq(key: string, models: string[], messages: any[]): Promise<string> {
  let last = "", limited = 0, wait = 0;
  for (const model of models) {
    const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ model, messages, temperature: 0.9, max_completion_tokens: 4000 }),
    });
    const d = await r.json().catch(() => ({}));
    if (r.ok) {
      const txt = d?.choices?.[0]?.message?.content;
      if (txt) return txt;
      last = "empty reply";
      continue;
    }
    last = d?.error?.message || `groq ${r.status}`;
    console.error(`brilliant: ${model} -> ${r.status} ${last}`);
    // each Groq model has its own rate limit, so a 429 on one model just means: try the next one
    if (r.status === 429) { limited++; wait = Math.max(wait, Math.ceil(parseFloat(r.headers.get("retry-after") || "0")) || 0); continue; }
    if (r.status === 401) throw Object.assign(new Error("bad key"), { status: 500 });
    // model gone / not vision / bad request for this model: try the next one
  }
  if (limited) throw Object.assign(new Error("busy"), { status: 429, wait: wait || 20 });
  throw new Error(last || "no model worked");
}

// light per-instance rate limit
const hits = new Map<string, number[]>();
function limited(ip: string) {
  const now = Date.now(), w = 10 * 60 * 1000, max = 30;
  const arr = (hits.get(ip) || []).filter((t) => now - t < w);
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) hits.clear();
  return arr.length > max;
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") || "";
  const cors: Record<string, string> = {
    "access-control-allow-origin": isAllowed(origin) ? origin : ALLOWED[0],
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type, x-access-code, authorization, apikey",
    "vary": "origin",
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json" } });

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method === "GET") {
    return json({ ok: true, vision: !!Deno.env.get("GROQ_API_KEY") });
  }
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (origin && !isAllowed(origin)) return json({ error: "Not allowed from this site." }, 403);

  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "anon";
  if (limited(ip)) return json({ error: "Slow down a little. Try again in a few minutes." }, 429);

  let b: any;
  try { b = await req.json(); } catch { return json({ error: "Bad request." }, 400); }

  const image = typeof b.image === "string" && b.image.startsWith("data:image/") ? b.image : "";
  if (image.length > 4_000_000) return json({ error: "That screenshot is too big. Try cropping it." }, 413);
  const convoIn: Turn[] | null = Array.isArray(b.convo) && b.convo.length
    ? b.convo
      .filter((t: any) => t && typeof t.text === "string" && t.text.trim())
      .slice(0, 60)
      .map((t: any) => ({ who: t.who === "me" ? "me" : "them", text: String(t.text).slice(0, 1000) }))
    : null;
  if (!image && !convoIn) return json({ error: "Add a screenshot or type their message." }, 400);

  const ask = buildAsk(b);
  const key = Deno.env.get("GROQ_API_KEY");

  try {
    if (key) {
      let raw: string;
      if (convoIn) {
        raw = await groq(key, TEXT_MODELS, [
          { role: "system", content: SYSTEM },
          { role: "user", content: `Conversation (oldest first):\n${transcript(convoIn)}\n\n${ask}` },
        ]);
      } else {
        raw = await groq(key, VISION_MODELS, [
          { role: "system", content: SYSTEM },
          {
            role: "user",
            content: [
              { type: "text", text: `Here is a screenshot of the conversation. Read it, then:\n${ask}` },
              { type: "image_url", image_url: { url: image } },
            ],
          },
        ]);
      }
      const out = clean(parseJSON(raw), convoIn);
      if (!out.replies.length) throw new Error("no replies");
      return json({ ...out, via: "groq" });
    }

    // No Groq key: use Josh's Cloudflare worker (text only).
    if (!convoIn) return json({ need: "transcript" });
    const code = req.headers.get("x-access-code") || String(b.code || "");
    if (!code) return json({ error: "Enter the access code to use this.", code: true }, 401);
    const r = await fetch(CF_AI_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-access-code": code },
      body: JSON.stringify({
        system: SYSTEM,
        prompt: `Conversation (oldest first):\n${transcript(convoIn)}\n\n${ask}`,
        maxTokens: 900,
      }),
    });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401 || r.status === 403) return json({ error: d.error || "That access code didn't work.", code: true }, 401);
    if (r.status === 429) return json({ error: d.error || "Too many requests. Wait a minute." }, 429);
    if (!r.ok) return json({ error: d.error || `AI server error ${r.status}.` }, 502);
    const out = clean(parseJSON(String(d.text || "")), convoIn);
    if (!out.replies.length) throw new Error("no replies");
    return json({ ...out, via: "cf" });
  } catch (e) {
    const status = (e as any)?.status;
    if (status === 429) {
      const wait = Math.min(120, (e as any)?.wait || 20);
      return new Response(JSON.stringify({ error: `Too many tries in a row. Wait ${wait} seconds and try again.`, retryAfter: wait }),
        { status: 429, headers: { ...cors, "content-type": "application/json", "retry-after": String(wait), "access-control-expose-headers": "retry-after" } });
    }
    console.error("brilliant:", (e as Error).message);
    return json({ error: "Couldn't write replies this time. Try again." }, 502);
  }
});
