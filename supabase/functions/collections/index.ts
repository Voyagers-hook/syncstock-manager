// collections: website collections chosen in SyncStock (e.g. Christmas Gift Ideas).
//
// Public (website):  GET ?slug=christmas-gifts
//   -> live title, items and price bands from Squarespace. Only visible, in-stock products.
//
// SyncStock page (POST JSON):
//   { action: "collections" }                         list collections with item counts
//   { action: "items", slug }                         items in a collection (name, price, stock)
//   { action: "search", slug, q }                     website products matching q, flagged if already in
//   { action: "add", slug, sq_product_id, product_id }
//   { action: "remove", slug, sq_product_id }
//   { action: "move", slug, sq_product_id, dir: -1|1 } reorder
//   { action: "create", title }                        new collection
//   { action: "set_active", slug, active }             hide or show a whole collection
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, x-client-info",
};
const SQ = "https://api.squarespace.com/1.0";
const CACHE_SECONDS = 180;

const BANDS = [
  { key: "under10", label: "Stocking fillers under £10", max: 10 },
  { key: "under25", label: "Under £25", max: 25 },
  { key: "under50", label: "Under £50", max: 50 },
  { key: "over50", label: "Bigger presents", max: Infinity },
];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}
const num = (v: any): number | null => { const n = parseFloat(v?.value ?? v); return isFinite(n) ? n : null; };
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

async function sqKey(supabase: any) {
  const { data } = await supabase.from("sync_secrets").select("value").eq("key", "squarespace_api_key").maybeSingle();
  const key = data?.value || Deno.env.get("SQUARESPACE_API_KEY");
  if (!key) throw new Error("Squarespace API key not set");
  return key;
}

// Squarespace lets you fetch up to 50 products by id in one call.
async function sqProducts(key: string, ids: string[]) {
  const out: any[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const r = await fetch(`${SQ}/commerce/products/${ids.slice(i, i + 50).join(",")}`, { headers: { Authorization: `Bearer ${key}`, "User-Agent": "SyncStock-Collections" } });
    if (!r.ok) throw new Error(`Squarespace ${r.status}`);
    const d = await r.json();
    out.push(...(d.products ?? []));
  }
  return out;
}

function toCard(p: any) {
  const vars: any[] = p.variants ?? [];
  let stock = 0, unlimited = false, price: number | null = null, sale: number | null = null, saleBase: number | null = null;
  for (const v of vars) {
    if (v.stock?.unlimited) unlimited = true; else stock += Number(v.stock?.quantity ?? 0);
    const base = num(v.pricing?.basePrice);
    if (base != null && (price == null || base < price)) price = base;
    if (v.pricing?.onSale) { const s = num(v.pricing?.salePrice); if (s != null && s > 0 && (sale == null || s < sale)) { sale = s; saleBase = base; } }
  }
  const onSale = sale != null;
  const img = (p.images ?? []).slice().sort((a: any, b: any) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))[0]?.url ?? "";
  return {
    id: p.id,
    name: p.name ?? "",
    price: onSale && saleBase != null ? saleBase : price,
    sale_price: onSale ? sale : null,
    on_sale: onSale,
    image_url: img,
    product_url: p.url ?? "",
    stock: unlimited ? null : stock,
    visible: p.isVisible !== false,
    multi: vars.length > 1,
  };
}

async function publicCollection(supabase: any, slug: string) {
  const cacheKey = `collection_${slug}`;
  const { data: cached } = await supabase.from("web_cache").select("body, updated_at").eq("key", cacheKey).maybeSingle();
  if (cached && Date.now() - Date.parse(cached.updated_at) < CACHE_SECONDS * 1000) return cached.body as string;
  try {
    const { data: col } = await supabase.from("web_collections").select("slug, title, active").eq("slug", slug).maybeSingle();
    if (!col) return JSON.stringify({ error: "Collection not found" });
    let items: any[] = [];
    if (col.active) {
      const { data: rows } = await supabase.from("web_collection_items").select("sq_product_id, position").eq("collection_slug", slug).order("position");
      const ids = (rows ?? []).map((r: any) => r.sq_product_id);
      if (ids.length) {
        const byId = new Map((await sqProducts(await sqKey(supabase), ids)).map((p: any) => [p.id, toCard(p)]));
        items = ids.map((id: string) => byId.get(id)).filter((c: any) => c && c.visible && c.product_url && (c.stock == null || c.stock > 0));
      }
    }
    const bands = BANDS.map((b, i) => ({
      key: b.key, label: b.label,
      items: items.filter((c) => { const p = c.sale_price ?? c.price ?? 0; const lo = i ? BANDS[i - 1].max : -1; return p >= lo && p < b.max; })
        .map(({ visible, ...rest }) => rest),
    }));
    const body = JSON.stringify({ slug, title: col.title, active: col.active, count: items.length, bands, updated: new Date().toISOString() });
    await supabase.from("web_cache").upsert({ key: cacheKey, body, updated_at: new Date().toISOString() });
    return body;
  } catch (e) {
    if (cached?.body) return cached.body as string; // serve the last good copy if Squarespace is down
    throw e;
  }
}

const clearCache = (supabase: any, slug: string) => supabase.from("web_cache").delete().eq("key", `collection_${slug}`);

// Website products from SyncStock: one row per Squarespace product, with price and total stock.
async function websiteProducts(supabase: any, opts: { q?: string; sqIds?: string[] }) {
  let query = supabase.from("channel_listings")
    .select("channel_product_id, sq_base_price, channel_price, variants!inner(id, product_id, products!inner(name), inventory(total_stock))")
    .eq("channel", "squarespace").limit(400);
  if (opts.q) query = query.ilike("variants.products.name", `%${opts.q}%`);
  if (opts.sqIds) query = query.in("channel_product_id", opts.sqIds);
  const { data, error } = await query;
  if (error) throw error;
  const map = new Map<string, any>();
  for (const r of data ?? []) {
    const v = (r as any).variants; if (!v) continue;
    const id = r.channel_product_id;
    const cur = map.get(id) ?? { sq_product_id: id, product_id: v.product_id, name: v.products?.name ?? "", price: null as number | null, stock: 0 };
    const p = num(r.sq_base_price ?? r.channel_price);
    if (p != null && (cur.price == null || p < cur.price)) cur.price = p;
    const inv = Array.isArray(v.inventory) ? v.inventory[0] : v.inventory;
    cur.stock += Number(inv?.total_stock ?? 0);
    map.set(id, cur);
  }
  return [...map.values()];
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    if (req.method === "GET") {
      const slug = new URL(req.url).searchParams.get("slug") || "christmas-gifts";
      return new Response(await publicCollection(supabase, slug), { headers: { ...CORS, "Content-Type": "application/json" } });
    }

    const b = await req.json().catch(() => ({}));
    const action = String(b.action ?? "");
    const slug = String(b.slug ?? "");

    if (action === "collections") {
      const { data: cols } = await supabase.from("web_collections").select("slug, title, active, created_at").order("created_at");
      const { data: counts } = await supabase.from("web_collection_items").select("collection_slug");
      const n = new Map<string, number>();
      for (const c of counts ?? []) n.set(c.collection_slug, (n.get(c.collection_slug) ?? 0) + 1);
      return json({ collections: (cols ?? []).map((c: any) => ({ ...c, count: n.get(c.slug) ?? 0 })) });
    }

    if (action === "create") {
      const title = String(b.title ?? "").trim();
      if (!title) return json({ error: "Give the collection a name." }, 400);
      const s = slugify(title);
      const { error } = await supabase.from("web_collections").insert({ slug: s, title });
      if (error) return json({ error: error.code === "23505" ? "A collection with that name already exists." : error.message }, 400);
      return json({ ok: true, slug: s });
    }

    if (!slug) return json({ error: "slug required" }, 400);

    if (action === "set_active") {
      await supabase.from("web_collections").update({ active: !!b.active }).eq("slug", slug);
      await clearCache(supabase, slug);
      return json({ ok: true });
    }

    if (action === "items") {
      const { data: rows } = await supabase.from("web_collection_items").select("sq_product_id, product_id, position").eq("collection_slug", slug).order("position");
      const ids = (rows ?? []).map((r: any) => r.sq_product_id);
      const info = new Map((ids.length ? await websiteProducts(supabase, { sqIds: ids }) : []).map((p: any) => [p.sq_product_id, p]));
      return json({ items: (rows ?? []).map((r: any) => ({ ...(info.get(r.sq_product_id) ?? { name: "(no longer on the website)", price: null, stock: 0 }), sq_product_id: r.sq_product_id, product_id: r.product_id, position: r.position })) });
    }

    if (action === "search") {
      const q = String(b.q ?? "").trim();
      if (q.length < 2) return json({ results: [] });
      const { data: rows } = await supabase.from("web_collection_items").select("sq_product_id").eq("collection_slug", slug);
      const inSet = new Set((rows ?? []).map((r: any) => r.sq_product_id));
      const results = (await websiteProducts(supabase, { q })).map((p: any) => ({ ...p, in_collection: inSet.has(p.sq_product_id) }))
        .sort((a: any, b2: any) => a.name.localeCompare(b2.name)).slice(0, 60);
      return json({ results });
    }

    if (action === "add") {
      const id = String(b.sq_product_id ?? "");
      if (!id) return json({ error: "sq_product_id required" }, 400);
      const { data: last } = await supabase.from("web_collection_items").select("position").eq("collection_slug", slug).order("position", { ascending: false }).limit(1).maybeSingle();
      const { error } = await supabase.from("web_collection_items").upsert(
        { collection_slug: slug, sq_product_id: id, product_id: b.product_id ?? null, position: (last?.position ?? 0) + 1 },
        { onConflict: "collection_slug,sq_product_id", ignoreDuplicates: true });
      if (error) return json({ error: error.message }, 400);
      await clearCache(supabase, slug);
      return json({ ok: true });
    }

    if (action === "remove") {
      await supabase.from("web_collection_items").delete().eq("collection_slug", slug).eq("sq_product_id", String(b.sq_product_id ?? ""));
      await clearCache(supabase, slug);
      return json({ ok: true });
    }

    if (action === "move") {
      const { data: rows } = await supabase.from("web_collection_items").select("id, sq_product_id").eq("collection_slug", slug).order("position");
      const list = rows ?? [];
      const i = list.findIndex((r: any) => r.sq_product_id === b.sq_product_id);
      const j = i + (Number(b.dir) < 0 ? -1 : 1);
      if (i < 0 || j < 0 || j >= list.length) return json({ ok: true });
      [list[i], list[j]] = [list[j], list[i]];
      for (let k = 0; k < list.length; k++) await supabase.from("web_collection_items").update({ position: k + 1 }).eq("id", list[k].id);
      await clearCache(supabase, slug);
      return json({ ok: true });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e: any) {
    return json({ error: e.message ?? String(e) }, 500);
  }
});
