// api/gemini.js
// Dilengkapi In-Memory Rate Limiter bawaan (Tanpa perlu setup database tambahan!)
const rateLimitMap = new Map();
const WINDOW_MS = 60 * 1000; // 1 menit
const MAX_REQ_PER_IP = 10;   // Maks 10 request per menit per IP

function isRateLimited(ip) {
  const now = Date.now();
  const record = rateLimitMap.get(ip) || { count: 0, startTime: now };
  if (now - record.startTime > WINDOW_MS) {
    record.count = 1;
    record.startTime = now;
  } else {
    record.count += 1;
  }
  rateLimitMap.set(ip, record);
  return record.count > MAX_REQ_PER_IP;
}

export default async function handler(req, res) {
  // 1. Strict CORS Protection
  const allowedOrigins = (process.env.ALLOWED_ORIGINS || "https://mahoyutit.github.io")
    .split(",")
    .map((o) => o.trim());
  const origin = req.headers.origin;

  if (origin && allowedOrigins.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  // Izinkan Same-Origin (jika frontend & backend sama-sama di Vercel) atau Origin yang terdaftar
  if (origin && !allowedOrigins.includes(origin) && !origin.endsWith(".vercel.app")) {
    return res.status(403).json({ error: "Akses ditolak oleh kebijakan CORS." });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  // 2. Cek Rate Limit per IP
  const clientIp = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
  if (isRateLimited(clientIp)) {
    return res.status(429).json({
      error: "Terlalu banyak permintaan. Silakan tunggu 1 menit sebelum mencoba lagi.",
    });
  }

  // 3. Cek API Key dari Environment Variable Server
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: "Server belum memiliki GEMINI_API_KEY di Environment Variables Vercel.",
    });
  }

  const { action, idea, language = "Bahasa Indonesia", tone = "Strategis & Eksekutif", fullPrompt } = req.body || {};
  let geminiPayload = {};

  // 4. Validasi Payload & Susun Prompt di Server
  if (action === "generate") {
    if (!idea || typeof idea !== "string" || idea.trim().length < 3) {
      return res.status(400).json({ error: "Ide prompt terlalu pendek." });
    }
    if (idea.length > 2000) {
      return res.status(400).json({ error: "Ide prompt terlalu panjang (maks 2000 karakter)." });
    }

    const systemPrompt = `Anda adalah Master Prompt Engineer spesialis "The Anatomy of a Claude Prompt".
Tugas Anda adalah menganalisis permintaan singkat pengguna, mengekstrapolasi detail yang relevan secara cerdas, dan menyusunnya menjadi Master Prompt 6-bagian yang sangat tajam, konkret, dan siap pakai.

Ikuti pedoman anatomi berikut dengan ketat:
1. Role: Mulai dengan "Act as a..." (atau "Bertindaklah sebagai..." jika Bahasa Indonesia). Tentukan level senioritas, spesialisasi mendalam, dan 1 kalimat prinsip prioritas kerja.
2. Task: Instruksi tugas utama yang spesifik, berorientasi hasil, dengan target waktu/cakupan jelas dan deliverable akhir.
3. Context: Awali dengan "Here's what I know:" (atau "Berikut konteks yang diketahui:") diikuti 4 poin bullet (- ) berisi detail produk/topik, tim/pelaku, sumber daya/batasan, dan risiko utama.
4. Reasoning: Jelaskan mengapa strategi/pendekatan ini penting ("The goal is..." / "Tujuannya adalah...").
5. StopConditions: Awali dengan "Only stop when:" (atau "Hanya berhenti ketika:") diikuti 3 poin bullet (- ) berisi syarat kualitas mutlak.
6. OutputFormat: Instruksikan format penyajian secara spesifik ("Present as..." / "Sajikan sebagai...") diikuti 4 poin bullet (- ).

Gunakan bahasa: ${language}.
Gaya bahasa: ${tone}.`;

    geminiPayload = {
      contents: [
        { parts: [{ text: `Ubah ide singkat ini menjadi Master Prompt sesuai struktur 6 bagian: "${idea.trim()}"` }] }
      ],
      systemInstruction: { parts: [{ text: systemPrompt }] },
      generationConfig: {
        maxOutputTokens: 2048,
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: {
            role: { type: "STRING" },
            task: { type: "STRING" },
            context: { type: "STRING" },
            reasoning: { type: "STRING" },
            stopConditions: { type: "STRING" },
            outputFormat: { type: "STRING" }
          },
          required: ["role", "task", "context", "reasoning", "stopConditions", "outputFormat"]
        }
      }
    };
  } else if (action === "simulate") {
    if (!fullPrompt || typeof fullPrompt !== "string" || fullPrompt.length > 6000) {
      return res.status(400).json({ error: "Prompt simulasi tidak valid atau terlalu panjang." });
    }
    geminiPayload = {
      contents: [{ parts: [{ text: fullPrompt.trim() }] }],
      generationConfig: { maxOutputTokens: 2048 }
    };
  } else {
    return res.status(400).json({ error: "Action tidak valid." });
  }

  // 5. Panggil Gemini API dari Server menggunakan Header x-goog-api-key
  try {
    const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify(geminiPayload),
      }
    );

    if (!response.ok) {
      const errText = await response.text();
      console.error("Gemini Upstream Error:", errText);
      return res.status(502).json({ error: "Gagal memproses respons dari AI Provider." });
    }

    const data = await response.json();
    const textResult = data?.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!textResult) {
      return res.status(502).json({ error: "AI tidak mengembalikan hasil." });
    }

    if (action === "generate") {
      return res.status(200).json({ result: JSON.parse(textResult) });
    }
    return res.status(200).json({ result: textResult });
  } catch (error) {
    console.error("Server Proxy Error:", error);
    return res.status(500).json({ error: "Terjadi kesalahan internal pada server proxy." });
  }
        }
