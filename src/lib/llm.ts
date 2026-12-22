import { env } from './env.js';

// LLM abstraction: Groq primary (fast, generous free tier), Gemini fallback. Returns null on any failure
// (no key, timeout, HTTP error) so callers always use deterministic fallbacks.
async function withTimeout(url: string, init: RequestInit, ms = 5000): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

async function gemini(prompt: string): Promise<string | null> {
  if (!env.GEMINI_API_KEY) return null;
  try {
    const res = await withTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL}:generateContent?key=${env.GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: 160, temperature: 0.7 },
        }),
      },
    );
    if (!res.ok) { console.error('[llm] gemini HTTP', res.status); return null; }
    const data: any = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    return typeof text === 'string' && text.trim() ? text.trim() : null;
  } catch {
    return null;
  }
}

async function groq(prompt: string): Promise<string | null> {
  if (!env.GROQ_API_KEY) return null;
  try {
    const res = await withTimeout('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.GROQ_API_KEY}` },
      body: JSON.stringify({
        model: env.GROQ_MODEL,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 160,
        temperature: 0.7,
      }),
    });
    if (!res.ok) { console.error('[llm] groq HTTP', res.status); return null; }
    const data: any = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    return typeof text === 'string' && text.trim() ? text.trim() : null;
  } catch {
    return null;
  }
}

export async function generateText(prompt: string): Promise<string | null> {
  return (await groq(prompt)) ?? (await gemini(prompt));
}

/** Every number in `text` must appear in `facts` — hallucination guard. */
export function numbersGrounded(text: string, facts: (number | string)[]): boolean {
  const allowed = new Set<string>();
  for (const f of facts) {
    for (const m of String(f).matchAll(/\d+(?:\.\d+)?/g)) allowed.add(m[0]);
  }
  for (const m of text.matchAll(/\d+(?:\.\d+)?/g)) {
    if (!allowed.has(m[0])) return false;
  }
  return true;
}
