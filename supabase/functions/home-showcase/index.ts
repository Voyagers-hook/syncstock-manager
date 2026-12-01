// home-showcase: data for the homepage "Most Popular Right Now" block.
// Three tabs, all live:
//   topsellers - ranked by real SyncStock orders (eBay + website) in the last 60 days
//   newitems   - newest products on the website
//   sale       - website products currently on sale
// Only visible, in-stock website products are shown, because every card links to the website.
// Results are cached in web_cache for a few minutes so the homepage loads fast.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, x-client-info",
};
const SQ = "https://api.squarespace.com/1.0";
const CACHE_KEY = "home_showcase_v3";
const CACHE_SECONDS = 300;
const PER_TAB = 8;
const TOP_DAYS = 60;

type Card = {
  name: string; price: number | null; sale_price: number | null; on_sale: boolean;
  image_url: string; product_url: string; stock: number | null;
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

function num(v: any): number | null {
  const n = parseFloat(v?.value ?? v);
  return isFinite(n) ? n : null;
}

async function allSquarespaceProducts(key: string): Promise<any[]> {
  const out: any[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 40; i++) {
    const url = cursor ? `${SQ}/commerce/products?cursor=${encodeURIComponent(cursor)}` : `${SQ}/commerce/products`;
    const r = await fetch(url, { headers: { Authorization: `Bearer ${key}`, "User-Agent": "SyncStock-HomeShowcase" } });
    if (!r.ok) throw new Error(`Squarespace ${r.status}`);
    const d = await r.json();
    out.push(...(d.products ?? []));
    if (!d.pagination?.hasNextPage) break;
    cursor = d.pagination.nextPageCursor;
  }
  return out;
}

// One card per Squarespace product. Stock is the total across variants.
// Price is the lowest variant price; sale uses the lowest sale price among variants on sale.
function toCard(p: any): (Card & { created: number; visible: boolean; discount: number }) | null {
  const vars: any[] = p.variants ?? [];
  if (!vars.length) return null;
  let stock = 0, unlimited = false, price: number | null = null, sale: number | null = null, onSale = false, salesBase: number | null = null;
  for (const v of vars) {
    if (v.stock?.unlimited) unlimited = true; else stock += Number(v.stock?.quantity ?? 0);
    const base = num(v.pricing?.basePrice);
    if (base != null && (price == null || base < price)) price = base;
    if (v.pricing?.onSale) {
      const s = num(v.pricing?.salePrice);
      if (s != null && s > 0 && (sale == null || s < sale)) { sale = s; salesBase = base; }
      onSale = true;
    }
  }
  const img = (p.images ?? []).slice().sort((a: any, b: any) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))[0]?.url ?? "";
  const isOnSale = onSale && sale != null;
  return {
    name: p.name ?? "",
    price: isOnSale && salesBase != null ? salesBase : price,
    sale_price: isOnSale ? sale : null,
    on_sale: isOnSale,
    image_url: img,
    product_url: p.url ?? "",
    stock: unlimited ? null : stock,
    created: Date.parse(p.createdOn ?? "") || 0,
    visible: p.isVisible !== false,
    discount: isOnSale && salesBase ? (salesBase - (sale as number)) / salesBase : 0,
  };
}

async function build(supabase: any): Promise<Record<string, Card[]>> {
  const { data: keyRow } = await supabase.from("sync_secrets").select("value").eq("key", "squarespace_api_key").maybeSingle();
  const key = keyRow?.value || Deno.env.get("SQUARESPACE_API_KEY");
  if (!key) throw new Error("Squarespace API key not set");

  const products = await allSquarespaceProducts(key);
  const cards = new Map<string, ReturnType<typeof toCard>>();
  for (const p of products) {
    const c = toCard(p);
    if (c && c.visible && c.product_url && c.image_url && (c.stock == null || c.stock > 0)) cards.set(p.id, c);
  }
  const strip = (c: any): Card => ({ name: c.name, price: c.price, sale_price: c.sale_price, on_sale: c.on_sale, image_url: c.image_url, product_url: c.product_url, stock: c.stock });

  // Top sellers from SyncStock orders (both shops), ranked by number of separate orders, then units.
  const since = new Date(Date.now() - TOP_DAYS * 864e5).toISOString();
  const { data: orders } = await supabase.from("orders").select("product_id, platform_order_id, quantity, status").gte("ordered_at", since).not("product_id", "is", null).limit(5000);
  const score = new Map<string, { orders: Set<string>; units: number }>();
  for (const o of orders ?? []) {
    if (String(o.status ?? "").toLowerCase().includes("cancel")) continue;
    const s = score.get(o.product_id) ?? { orders: new Set<string>(), units: 0 };
    s.orders.add(o.platform_order_id); s.units += Number(o.quantity ?? 1);
    score.set(o.product_id, s);
  }
  const pids = [...score.keys()];
  const sqFor = new Map<string, string>();
  for (let i = 0; i < pids.length; i += 200) {
    const { data: links } = await supabase.from("channel_listings").select("channel_product_id, variants!inner(product_id)").eq("channel", "squarespace").in("variants.product_id", pids.slice(i, i + 200));
    for (const l of links ?? []) { const pid = (l as any).variants?.product_id; if (pid && !sqFor.has(pid)) sqFor.set(pid, l.channel_product_id); }
  }
  const ranked = pids
    .map((pid) => ({ pid, sq: sqFor.get(pid), s: score.get(pid)! }))
    .filter((x) => x.sq && cards.has(x.sq))
    .sort((a, b) => b.s.orders.size - a.s.orders.size || b.s.units - a.s.units);
  const seen = new Set<string>();
  const topsellers: Card[] = [];
  for (const x of ranked) { if (seen.has(x.sq!)) continue; seen.add(x.sq!); topsellers.push(strip(cards.get(x.sq!))); if (topsellers.length >= PER_TAB) break; }

  const all = [...cards.values()] as any[];
  // New items skips unlimited-stock products (competition tickets, pre-orders) so the tab shows real kit.
  const newitems = all.filter((c) => c.stock != null).sort((a, b) => b.created - a.created).slice(0, PER_TAB).map(strip);
  // sale = the 8 biggest discounts (what older copies of the block show).
  // sale_pool = every sale item (up to 60), so the block can show a different 8 on each visit.
  const salePool = all.filter((c) => c.on_sale).sort((a, b) => b.discount - a.discount).slice(0, 60).map(strip);
  const sale = salePool.slice(0, PER_TAB);

  return { topsellers, newitems, sale, sale_pool: salePool };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const { data: cached } = await supabase.from("web_cache").select("body, updated_at").eq("key", CACHE_KEY).maybeSingle();
    if (cached && Date.now() - Date.parse(cached.updated_at) < CACHE_SECONDS * 1000) {
      return new Response(cached.body, { headers: { ...CORS, "Content-Type": "application/json" } });
    }
    const data = await build(supabase);
    const body = JSON.stringify({ ...data, updated: new Date().toISOString() });
    await supabase.from("web_cache").upsert({ key: CACHE_KEY, body, updated_at: new Date().toISOString() });
    return new Response(body, { headers: { ...CORS, "Content-Type": "application/json" } });
  } catch (e: any) {
    // If the live build fails, serve the last good copy rather than an empty block.
    const { data: stale } = await supabase.from("web_cache").select("body").eq("key", CACHE_KEY).maybeSingle();
    if (stale?.body) return new Response(stale.body, { headers: { ...CORS, "Content-Type": "application/json" } });
    return json({ error: e.message }, 500);
  }
});
