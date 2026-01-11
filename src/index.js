/**
 * Cloudflare Worker: Feedback + AI + D1 + KV cache + Dashboard
 *
 * Routes:
 *  GET  /                 -> feedback form
 *  GET  /dashboard         -> dashboard UI
 *  POST /api/feedback      -> insert into D1 (with AI analysis), invalidate KV cache
 *  GET  /api/insights      -> fetch latest 10 (KV cache -> D1 fallback)
 *
 * KV test:
 *  GET  /api/kv/set
 *  GET  /api/kv/get
 */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // ---------- KV test endpoints ----------
    if (url.pathname === "/api/kv/set" && request.method === "GET") {
      await env.INSIGHTS.put("kv_test", "hello_kv_" + Date.now());
      return text("Wrote kv_test");
    }

    if (url.pathname === "/api/kv/get" && request.method === "GET") {
      const v = await env.INSIGHTS.get("kv_test");
      return json({ kv_test: v });
    }

    // ---------- Pages ----------
    if (url.pathname === "/" && request.method === "GET") {
      return html(HTML_FORM);
    }

    if (url.pathname === "/dashboard" && request.method === "GET") {
      return html(DASHBOARD_HTML);
    }

    // ---------- API: POST /api/feedback ----------
    if (url.pathname === "/api/feedback" && request.method === "POST") {
      try {
        const { text, source } = await request.json();

        if (!text || !source) {
          return json({ error: "Missing text or source" }, 400);
        }

        // 1) AI: summary + sentiment
        const { summary, sentiment } = await analyzeWithAI(env, text);

        // 2) D1 insert
        const insert = await env.feedback_db
          .prepare(
            `INSERT INTO feedback (message, source, summary, sentiment, created_at)
             VALUES (?, ?, ?, ?, datetime('now'))`
          )
          .bind(text, source, summary, sentiment)
          .run();

        const id = insert?.meta?.last_row_id ?? null;

        // 3) KV invalidate cache (optional — don’t fail request if KV fails)
        try {
          await env.INSIGHTS.delete("latest_insights");
          await env.INSIGHTS.put("last_updated", new Date().toISOString());
        } catch (e) {
          console.log("KV invalidate failed:", e?.message || e);
        }

        return json({ success: true, id, summary, sentiment }, 200);
      } catch (e) {
        return json({ error: e?.message || String(e) }, 500);
      }
    }

    // ---------- API: GET /api/insights ----------
    if (url.pathname === "/api/insights" && request.method === "GET") {
      try {
        // 1) KV cache first
        try {
          const cached = await env.INSIGHTS.get("latest_insights");
          if (cached) {
            return new Response(cached, {
              headers: { "Content-Type": "application/json" },
            });
          }
        } catch (e) {
          console.log("KV read failed:", e?.message || e);
        }

        // 2) D1 fallback
        const { results } = await env.feedback_db
          .prepare(
            `SELECT id, message, source, summary, sentiment, created_at
             FROM feedback
             ORDER BY created_at DESC
             LIMIT 10`
          )
          .all();

        const body = JSON.stringify(results || []);

        // 3) Store in KV cache
        try {
          await env.INSIGHTS.put("latest_insights", body, { expirationTtl: 60 }); // cache 60s
        } catch (e) {
          console.log("KV write failed:", e?.message || e);
        }

        return new Response(body, {
          headers: { "Content-Type": "application/json" },
        });
      } catch (e) {
        return json({ error: e?.message || String(e) }, 500);
      }
    }

    return text("Not Found", 404);
  },
};

// ---------------- Helpers ----------------

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function html(str, status = 200) {
  return new Response(str, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

function text(str, status = 200) {
  return new Response(str, { status, headers: { "Content-Type": "text/plain" } });
}

// Workers AI analysis
async function analyzeWithAI(env, text) {
  // If AI binding isn’t available, degrade gracefully
  if (!env.AI || !env.AI.run) {
    return { summary: "AI unavailable", sentiment: "neutral" };
  }

  const prompt =
    `Analyze the user feedback below and return ONLY valid JSON with keys:\n` +
    `{"summary":"(<=100 chars)","sentiment":"positive|negative|neutral"}\n\n` +
    `FEEDBACK:\n${text}`;

  const aiResponse = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", {
    messages: [{ role: "user", content: prompt }],
  });

  const raw = aiResponse?.response || "";
  let summary = "No summary";
  let sentiment = "neutral";

  try {
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      if (typeof parsed.summary === "string") summary = parsed.summary.slice(0, 120);
      if (typeof parsed.sentiment === "string") sentiment = parsed.sentiment.toLowerCase();
      if (!["positive", "negative", "neutral"].includes(sentiment)) sentiment = "neutral";
    }
  } catch (e) {
    console.log("AI parse error:", e?.message || e);
  }

  return { summary, sentiment };
}

// ---------------- HTML ----------------

const HTML_FORM = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Submit Feedback</title>
  <style>
    body {
      font-family: system-ui, -apple-system, sans-serif;
      max-width: 720px;
      margin: 60px auto;
      padding: 24px;
      line-height: 1.5;
      color: #1f2937;
    }
    h1 { font-size: 34px; margin-bottom: 22px; text-align: center; }
    label { display: block; margin-top: 14px; font-weight: 600; }
    input, textarea {
      width: 100%;
      padding: 10px 12px;
      margin-top: 6px;
      border: 1px solid #d1d5db;
      border-radius: 6px;
      font-size: 14px;
    }
    textarea { min-height: 140px; resize: vertical; }
    button {
      margin-top: 18px;
      padding: 12px 18px;
      border: 0;
      border-radius: 6px;
      background: #2563eb;
      color: white;
      font-size: 16px;
      cursor: pointer;
      width: 220px;
    }
    button:hover { background: #1d4ed8; }
    .row { display: flex; justify-content: center; }
    #result {
      margin-top: 18px;
      padding: 14px;
      border-radius: 6px;
      display: none;
    }
    .success { background: #dcfce7; border: 1px solid #86efac; color: #14532d; }
    .error { background: #fee2e2; border: 1px solid #fca5a5; color: #7f1d1d; }
    .links {
      margin-top: 18px;
      text-align: center;
      color: #6b7280;
      font-size: 14px;
    }
    a { color: #2563eb; text-decoration: none; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <h1>Submit Feedback</h1>

  <form id="feedbackForm">
    <label for="text">Feedback:</label>
    <textarea id="text" required placeholder="Share your thoughts..."></textarea>

    <label for="source">Source:</label>
    <input id="source" required placeholder="e.g., mobile app, website, email" />

    <div class="row">
      <button type="submit">Submit Feedback</button>
    </div>
  </form>

  <div id="result"></div>

  <div class="links">
    <a href="/dashboard">View Dashboard</a> •
    <a href="/api/insights" target="_blank">Raw Insights JSON</a> •
    <a href="/api/kv/set" target="_blank">KV Set</a> •
    <a href="/api/kv/get" target="_blank">KV Get</a>
  </div>

  <script>
    const form = document.getElementById("feedbackForm");
    const resultDiv = document.getElementById("result");

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      resultDiv.style.display = "none";

      const text = document.getElementById("text").value.trim();
      const source = document.getElementById("source").value.trim();

      try {
        const resp = await fetch("/api/feedback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, source }),
        });

        const data = await resp.json();

        if (!resp.ok) throw new Error(data.error || "Request failed");

        resultDiv.className = "success";
        resultDiv.innerHTML =
          "<strong>Saved!</strong><br/>" +
          "Summary: " + (data.summary || "") + "<br/>" +
          "Sentiment: " + (data.sentiment || "");
        form.reset();
      } catch (err) {
        resultDiv.className = "error";
        resultDiv.innerHTML = "<strong>Error:</strong> " + (err.message || err);
      }

      resultDiv.style.display = "block";
    });
  </script>
</body>
</html>
`;

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Feedback Dashboard</title>
  <style>
    body {
      font-family: system-ui, -apple-system, sans-serif;
      background: #f6f7fb;
      margin: 0;
      color: #111827;
    }
    .container { max-width: 1100px; margin: 0 auto; padding: 28px; }
    header {
      background: white;
      border-radius: 10px;
      padding: 22px;
      box-shadow: 0 2px 10px rgba(0,0,0,0.06);
      margin-bottom: 18px;
    }
    h1 { margin: 0 0 10px 0; font-size: 26px; }
    .toplinks { font-size: 14px; color: #6b7280; }
    .toplinks a { color: #2563eb; text-decoration: none; }
    .toplinks a:hover { text-decoration: underline; }

    .stats { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 14px; }
    .stat {
      background: #f3f4f6;
      border-radius: 8px;
      padding: 10px 14px;
      font-size: 14px;
    }
    .stat strong { color: #2563eb; font-size: 18px; margin-right: 6px; }

    .controls {
      background: white;
      border-radius: 10px;
      padding: 14px 16px;
      box-shadow: 0 2px 10px rgba(0,0,0,0.06);
      margin-bottom: 18px;
      display: flex;
      gap: 10px;
      align-items: center;
      flex-wrap: wrap;
    }
    .btn {
      border: 2px solid #e5e7eb;
      background: white;
      padding: 8px 12px;
      border-radius: 8px;
      cursor: pointer;
      font-weight: 600;
      font-size: 14px;
    }
    .btn.active { border-color: #2563eb; color: white; background: #2563eb; }
    .btn.pos.active { background: #16a34a; border-color: #16a34a; }
    .btn.neu.active { background: #6b7280; border-color: #6b7280; }
    .btn.neg.active { background: #dc2626; border-color: #dc2626; }

    .grid {
      display: grid;
      gap: 14px;
      grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
    }
    .card {
      background: white;
      border-radius: 10px;
      padding: 16px;
      box-shadow: 0 2px 10px rgba(0,0,0,0.06);
      border-left: 4px solid #e5e7eb;
    }
    .card.positive { border-left-color: #16a34a; }
    .card.neutral { border-left-color: #6b7280; }
    .card.negative { border-left-color: #dc2626; }

    .row { display: flex; justify-content: space-between; gap: 8px; align-items: start; }
    .badge {
      font-size: 12px;
      font-weight: 800;
      text-transform: uppercase;
      padding: 4px 10px;
      border-radius: 999px;
      white-space: nowrap;
    }
    .badge.positive { background: #dcfce7; color: #14532d; }
    .badge.neutral  { background: #e5e7eb; color: #111827; }
    .badge.negative { background: #fee2e2; color: #7f1d1d; }

    .source { font-size: 13px; color: #6b7280; font-weight: 600; }
    .msg { margin: 12px 0; font-size: 15px; }
    .summary {
      background: #f3f4f6;
      border-radius: 8px;
      padding: 10px;
      font-size: 14px;
      border-left: 3px solid #2563eb;
      color: #374151;
    }
    .time { margin-top: 10px; font-size: 12px; color: #9ca3af; }
    .center { text-align: center; padding: 40px; color: #6b7280; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>📊 Feedback Dashboard</h1>
      <div class="toplinks">
        <a href="/">Back to Form</a> •
        <a href="/api/insights" target="_blank">Raw Insights JSON</a>
      </div>
      <div class="stats">
        <div class="stat"><strong id="total">0</strong>Total</div>
        <div class="stat"><strong id="pos">0</strong>Positive</div>
        <div class="stat"><strong id="neu">0</strong>Neutral</div>
        <div class="stat"><strong id="neg">0</strong>Negative</div>
      </div>
    </header>

    <div class="controls">
      <span style="font-weight:700;color:#6b7280;">Filter:</span>
      <button class="btn active" data-filter="all">All</button>
      <button class="btn pos" data-filter="positive">Positive</button>
      <button class="btn neu" data-filter="neutral">Neutral</button>
      <button class="btn neg" data-filter="negative">Negative</button>
      <button class="btn" id="refresh">Refresh</button>
    </div>

    <div id="content" class="center">Loading…</div>
  </div>

  <script>
    let all = [];
    let filter = "all";

    async function load() {
      document.getElementById("content").className = "center";
      document.getElementById("content").textContent = "Loading…";

      const resp = await fetch("/api/insights", { cache: "no-store" });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || "Failed to fetch");

      all = Array.isArray(data) ? data : [];
      stats();
      render();
    }

    function stats() {
      const total = all.length;
      const pos = all.filter(x => x.sentiment === "positive").length;
      const neu = all.filter(x => x.sentiment === "neutral").length;
      const neg = all.filter(x => x.sentiment === "negative").length;

      document.getElementById("total").textContent = total;
      document.getElementById("pos").textContent = pos;
      document.getElementById("neu").textContent = neu;
      document.getElementById("neg").textContent = neg;
    }

    function escapeHTML(s) {
      const d = document.createElement("div");
      d.textContent = s == null ? "" : String(s);
      return d.innerHTML;
    }

    function timeAgo(ts) {
      if (!ts) return "";
      const d = new Date(ts);
      const diff = Date.now() - d.getTime();
      const mins = Math.floor(diff / 60000);
      const hrs = Math.floor(diff / 3600000);
      const days = Math.floor(diff / 86400000);
      if (mins < 1) return "Just now";
      if (mins < 60) return mins + "m ago";
      if (hrs < 24) return hrs + "h ago";
      if (days < 7) return days + "d ago";
      return d.toLocaleString();
    }

    function render() {
      const items = filter === "all" ? all : all.filter(x => x.sentiment === filter);

      if (!items.length) {
        document.getElementById("content").className = "center";
        document.getElementById("content").textContent = "No feedback yet for this filter.";
        return;
      }

      const cards = items.map(f => {
        const sentiment = f.sentiment || "neutral";
        return \`
          <div class="card \${sentiment}">
            <div class="row">
              <div class="source">📍 \${escapeHTML(f.source || "")}</div>
              <div class="badge \${sentiment}">\${escapeHTML(sentiment)}</div>
            </div>
            <div class="msg">\${escapeHTML(f.message || "")}</div>
            <div class="summary">\${escapeHTML(f.summary || "No summary")}</div>
            <div class="time">\${timeAgo(f.created_at)}</div>
          </div>
        \`;
      }).join("");

      document.getElementById("content").className = "";
      document.getElementById("content").innerHTML = \`<div class="grid">\${cards}</div>\`;
    }

    document.querySelectorAll(".btn[data-filter]").forEach(b => {
      b.addEventListener("click", () => {
        document.querySelectorAll(".btn[data-filter]").forEach(x => x.classList.remove("active"));
        b.classList.add("active");
        filter = b.dataset.filter;
        render();
      });
    });

    document.getElementById("refresh").addEventListener("click", load);

    load().catch(err => {
      document.getElementById("content").className = "center";
      document.getElementById("content").textContent = "Error: " + (err.message || err);
    });
  </script>
</body>
</html>
`;
