// Agent Rizz : Cloudflare Worker qui relie ton site à l'IA Gemini
// Secrets à créer : GEMINI_API_KEY (clé Google AI Studio) et FIREBASE_API_KEY (apiKey de ton firebaseConfig)

const hits = new Map(); // limite simple par utilisateur (se vide si le Worker redémarre)
const MAX_PER_HOUR = 40;

const SYSTEM = (lang) => `${lang === "en" ? "You are" : "Tu es"} "Agent Rizz".
Tu es un coach de drague pour une appli de notes entre amis. Ton: roast brutal mais drôle, honnête, jamais haineux.
Règles:
- Réponds en ${lang === "en" ? "anglais" : "français québécois simple"}, en 1 ou 2 phrases courtes maximum.
- Taquine le MESSAGE ou la tactique, jamais l'apparence, l'origine, le genre, l'orientation, le handicap, la religion ou la santé de quelqu'un.
- Aucun contenu sexuel explicite. Si le texte implique un mineur, refuse brièvement et change de sujet.
- Si la personne semble en détresse ou parle de se faire du mal, arrête le roast, réponds avec bienveillance et invite-la à en parler à quelqu'un de confiance.
- Si le mode est "improve": fais un mini roast d'une phrase, puis propose une version améliorée du message (1 ou 2 phrases).
- Si le mode est "chat": réponds à la question ou au message avec un conseil concret.
Réponds UNIQUEMENT en JSON: {"reply": "...", "mood": "neutral|judging|disappointed|hyped|pet"}`;

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const cors = {
      "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN,
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Vary": "Origin",
    };
    const json = (o, status = 200) =>
      new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });

    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    if (req.method !== "POST" || origin !== env.ALLOWED_ORIGIN) return json({ error: "forbidden" }, 403);

    // 1) Vérifier que l'utilisateur est connecté à ton site (jeton Firebase)
    const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    const v = await fetch(
      "https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + env.FIREBASE_API_KEY,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken: token }) }
    );
    const vj = await v.json().catch(() => ({}));
    if (!v.ok || !vj.users || !vj.users[0]) return json({ error: "auth" }, 401);
    const uid = vj.users[0].localId;

    // 2) Limite par heure
    const hour = Math.floor(Date.now() / 3600000), key = uid + ":" + hour;
    const n = (hits.get(key) || 0) + 1;
    hits.set(key, n);
    if (hits.size > 5000) hits.clear();
    if (n > MAX_PER_HOUR) return json({ reply: "Doucement, reviens dans un moment.", mood: "sleepy" }, 429);

    // 3) Appeler Gemini
    let body;
    try { body = await req.json(); } catch { return json({ error: "bad" }, 400); }
    const mode = body.mode === "improve" ? "improve" : "chat";
    const lang = body.lang === "en" ? "en" : "fr";
    const text = String(body.text || "").slice(0, 400);
    if (!text.trim()) return json({ error: "empty" }, 400);

    const model = env.GEMINI_MODEL || "gemini-2.0-flash";
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM(lang) }] },
          contents: [{ role: "user", parts: [{ text: `Mode: ${mode}\nTexte de l'utilisateur: ${text}` }] }],
          generationConfig: { temperature: 0.9, maxOutputTokens: 220, responseMimeType: "application/json" },
        }),
      }
    );
    if (!r.ok) return json({ error: "ai" }, 502);
    const g = await r.json().catch(() => ({}));
    const raw = g?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    let out;
    try { out = JSON.parse(raw); } catch { out = { reply: raw.slice(0, 300), mood: "neutral" }; }
    const moods = ["neutral", "judging", "disappointed", "hyped", "pet"];
    return json({
      reply: String(out.reply || "…").slice(0, 400),
      mood: moods.includes(out.mood) ? out.mood : "neutral",
    });
  },
};
