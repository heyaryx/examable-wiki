// Vercel Serverless Function: fetches & CDN-caches MCQ question images from examable.org
// GET /api/mcq-image?paper_code=9701_m25_qp_12&q=1

const paperTokenCache = new Map(); // paper_code -> { exp, map: { [qnum]: url } }
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

async function getPaperImageMap(paperCode) {
  const now = Date.now();
  const cached = paperTokenCache.get(paperCode);
  if (cached && cached.exp > now) return cached.map;

  const qUrl = `https://examable.org/api/mcq/questions?paper_code=${encodeURIComponent(paperCode)}&mode=exam`;
  const r = await fetch(qUrl, {
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  if (!r.ok) {
    throw new Error(`Failed to fetch paper ${paperCode}: HTTP ${r.status}`);
  }
  const data = await r.json();
  const map = {};
  for (const item of data.items || []) {
    if (item.question_image_url) {
      map[String(item.question_number)] = item.question_image_url.startsWith("http")
        ? item.question_image_url
        : `https://examable.org${item.question_image_url}`;
    }
  }
  paperTokenCache.set(paperCode, { exp: now + CACHE_TTL_MS, map });
  return map;
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  const paperCode = String(req.query.paper_code || "").trim();
  const qNum = String(req.query.q || "").trim();
  if (!paperCode || !qNum) {
    return res.status(400).json({ error: "paper_code and q are required" });
  }

  try {
    const map = await getPaperImageMap(paperCode);
    const imgUrl = map[qNum];
    if (!imgUrl) {
      return res.status(404).json({ error: "Image not found for question" });
    }

    const imgRes = await fetch(imgUrl, { headers: { "User-Agent": "Mozilla/5.0" } });
    if (!imgRes.ok) {
      return res.status(imgRes.status).end();
    }

    const contentType = imgRes.headers.get("content-type") || "image/png";
    const buf = Buffer.from(await imgRes.arrayBuffer());
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=31536000, immutable");
    return res.status(200).send(buf);
  } catch (err) {
    return res.status(502).json({ error: String(err.message || err) });
  }
}
