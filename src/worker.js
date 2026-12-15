// Baby Purchase API — Cloudflare Worker + D1
// Static files are served from ./public via the ASSETS binding; only /api/* reaches this code.

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

const err = (status, message) => json({ error: message }, status);

const str = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const int = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : NaN;
};

// DB row -> shape the front-end already uses
function toPurchase(row, lines) {
  return {
    id: row.id,
    date: row.date,
    time: row.time,
    shop: row.shop,
    total: row.total,
    payment: row.payment,
    note: row.note,
    receipt: row.receipt,
    bag: row.bag,
    checked: !!row.checked,
    lines: lines.map((l) => ({
      name: l.name,
      qty: l.qty,
      price: l.price,
      category: l.category,
      subtotal: l.subtotal,
    })),
  };
}

function validate(body) {
  if (!body || typeof body !== "object") return "無效的資料";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str(body.date))) return "日期格式錯誤";
  if (!/^\d{2}:\d{2}$/.test(str(body.time))) return "時間格式錯誤";
  if (!str(body.shop)) return "請填寫店家";
  const total = int(body.total);
  if (!Number.isFinite(total) || total < 0) return "刷卡總額無效";
  if (body.lines != null && !Array.isArray(body.lines)) return "商品明細格式錯誤";
  for (const l of body.lines ?? []) {
    if (!str(l?.name)) return "商品名稱不可為空";
    const qty = int(l.qty), price = int(l.price);
    if (!Number.isFinite(qty) || qty < 0 || !Number.isFinite(price) || price < 0)
      return "商品數量或單價無效";
  }
  return null;
}

async function listPurchases(env) {
  const [p, l] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM purchases ORDER BY date, time, created_at, id"),
    env.DB.prepare("SELECT * FROM purchase_lines ORDER BY id"),
  ]);
  const byPurchase = new Map();
  for (const line of l.results) {
    if (!byPurchase.has(line.purchase_id)) byPurchase.set(line.purchase_id, []);
    byPurchase.get(line.purchase_id).push(line);
  }
  return p.results.map((row) => toPurchase(row, byPurchase.get(row.id) ?? []));
}

async function createPurchase(env, body) {
  const bad = validate(body);
  if (bad) return err(400, bad);

  const date = str(body.date), time = str(body.time);
  let id = str(body.id, 40); // allowed only so localStorage data can be imported
  if (id && !/^\d{8}-\d{4}-\d{2,}$/.test(id)) return err(400, "交易編號格式錯誤");

  if (!id) {
    // Server-generated: YYYYMMDD-HHMM-NN, NN = next free sequence for that minute.
    const prefix = date.replaceAll("-", "") + "-" + time.replace(":", "") + "-";
    const { results } = await env.DB.prepare(
      "SELECT id FROM purchases WHERE id LIKE ?1"
    ).bind(prefix + "%").all();
    const used = results.map((r) => Number(r.id.slice(prefix.length))).filter(Number.isFinite);
    id = prefix + String(Math.max(0, ...used) + 1).padStart(2, "0");
  }

  const total = int(body.total);
  const rawLines = body.lines ?? [];
  const lines = rawLines.map((l) => {
    const qty = int(l.qty), price = int(l.price);
    // Only one item: its amount is the whole card total.
    if (rawLines.length === 1) {
      return {
        name: str(l.name), qty,
        price: qty > 0 ? Math.round(total / qty) : total,
        category: str(l.category, 50), subtotal: total,
      };
    }
    return { name: str(l.name), qty, price, category: str(l.category, 50), subtotal: qty * price };
  });

  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO purchases (id, date, time, shop, total, payment, note, receipt, bag, checked)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)`
      ).bind(
        id, date, time, str(body.shop), int(body.total),
        str(body.payment, 50), str(body.note, 500), str(body.receipt, 50), str(body.bag, 100),
        body.checked ? 1 : 0
      ),
      ...lines.map((l) =>
        env.DB.prepare(
          `INSERT INTO purchase_lines (purchase_id, name, qty, price, category, subtotal)
           VALUES (?1,?2,?3,?4,?5,?6)`
        ).bind(id, l.name, l.qty, l.price, l.category, l.subtotal)
      ),
    ]);
  } catch (e) {
    if (String(e).includes("UNIQUE")) return err(409, "交易編號已存在");
    throw e;
  }

  const row = await env.DB.prepare("SELECT * FROM purchases WHERE id = ?1").bind(id).first();
  return json(toPurchase(row, lines), 201);
}

async function deletePurchase(env, id) {
  // Explicit line delete too, so we don't depend on foreign_keys being enforced.
  const [, res] = await env.DB.batch([
    env.DB.prepare("DELETE FROM purchase_lines WHERE purchase_id = ?1").bind(id),
    env.DB.prepare("DELETE FROM purchases WHERE id = ?1").bind(id),
  ]);
  return res.meta.changes ? json({ ok: true }) : err(404, "找不到這筆採購");
}

async function setChecked(env, id, body) {
  if (typeof body?.checked !== "boolean") return err(400, "checked 必須是 true/false");
  const res = await env.DB.prepare("UPDATE purchases SET checked = ?1 WHERE id = ?2")
    .bind(body.checked ? 1 : 0, id).run();
  return res.meta.changes ? json({ ok: true, checked: body.checked }) : err(404, "找不到這筆採購");
}

async function readJson(request) {
  try { return await request.json(); } catch { return null; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    try {
      const m = url.pathname.match(/^\/api\/purchases(?:\/([^/]+?)(\/check)?)?\/?$/);
      if (!m) return err(404, "Not found");
      const [, rawId, check] = m;
      const id = rawId && decodeURIComponent(rawId);

      if (!id) {
        if (request.method === "GET") return json(await listPurchases(env));
        if (request.method === "POST") return await createPurchase(env, await readJson(request));
      } else if (check) {
        if (request.method === "PATCH") return await setChecked(env, id, await readJson(request));
      } else if (request.method === "DELETE") {
        return await deletePurchase(env, id);
      }
      return err(405, "Method not allowed");
    } catch (e) {
      console.error(e);
      return err(500, "伺服器錯誤");
    }
  },
};
