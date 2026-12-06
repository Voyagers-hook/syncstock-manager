import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export interface TopSeller {
  variant_key: string;
  item_name: string;
  sku: string | null;
  total_quantity: number;
  total_revenue: number;
  // Profit after selling fees and cost price (before postage). null when the cost price isn't set.
  total_profit: number | null;
  fees: number;
  platforms: string[];
}

export type TopSellerSort = "quantity" | "revenue" | "profit";

// Same fee rates SyncStock uses for its other profit figures.
const FEES: Record<string, { pct: number; fixed: number }> = {
  ebay: { pct: 0.1308, fixed: 0.384 },
  squarespace: { pct: 0.02, fixed: 0.25 },
};

export interface TopSellersOptions {
  from?: string | null; // ISO date (inclusive)
  to?: string | null; // ISO date (exclusive)
  order?: "desc" | "asc"; // desc = best sellers, asc = worst sellers
}

async function pageAll<T>(build: (from: number, to: number) => any): Promise<T[]> {
  const out: T[] = [];
  let from = 0;
  while (true) {
    const { data, error } = await build(from, from + 999);
    if (error) throw error;
    if (!data?.length) break;
    out.push(...(data as T[]));
    if (data.length < 1000) break;
    from += 1000;
  }
  return out;
}

// limit 0 = every item that sold in the period.
export function useTopSellers(
  limit = 12,
  sortBy: TopSellerSort = "quantity",
  opts: TopSellersOptions = {},
) {
  const { from = null, to = null, order = "desc" } = opts;
  return useQuery({
    queryKey: ["top-sellers", limit, sortBy, from, to, order],
    queryFn: async (): Promise<TopSeller[]> => {
      // Orders in range (paginated — the old 1000-row cap silently dropped data).
      const orders = await pageAll<any>((f, t) => {
        let q = supabase
          .from("orders")
          .select("sku, item_name, quantity, unit_price, total_price, platform, ordered_at, product_id")
          .range(f, t);
        if (from) q = q.gte("ordered_at", from);
        if (to) q = q.lt("ordered_at", to);
        return q;
      });
      if (!orders.length) return [];

      // Build a resolver so a merged item's sales combine across channels: map each
      // (channel + the id eBay/Squarespace sends) to the shared variant, and label
      // that variant with its product name + option.
      const [listings, variants, products] = await Promise.all([
        pageAll<any>((f, t) => supabase.from("channel_listings").select("variant_id, channel, channel_sku, channel_variant_id").range(f, t)),
        pageAll<any>((f, t) => supabase.from("variants").select("id, product_id, option1, option2, cost_price").range(f, t)),
        pageAll<any>((f, t) => supabase.from("products").select("id, name, cost_price").range(f, t)),
      ]);
      const productName = new Map<string, string>();
      const productCost = new Map<string, number>();
      for (const p of products) { productName.set(p.id, p.name); if (Number(p.cost_price) > 0) productCost.set(p.id, Number(p.cost_price)); }
      const variantCost = new Map<string, number>();
      for (const v of variants) {
        const c = Number(v.cost_price) > 0 ? Number(v.cost_price) : productCost.get(v.product_id);
        if (c) variantCost.set(v.id, c);
      }
      const vlabel = new Map<string, string>();
      for (const v of variants) {
        const opt = [v.option1, v.option2].filter(Boolean).join(" / ");
        const base = productName.get(v.product_id) ?? "Unknown";
        vlabel.set(v.id, opt ? `${base} — ${opt}` : base);
      }
      // Key by channel + PRODUCT + sku, because eBay variation SKUs ("Yellow", "Red",
      // "S"...) are reused across many listings — keying on sku alone piled every
      // "Yellow" sale onto one product. Orders carry product_id, so we scope by it.
      const vToP = new Map<string, string>();
      for (const v of variants) vToP.set(v.id, v.product_id);
      const index = new Map<string, string>(); // channel|product|id -> variant_id
      for (const l of listings) {
        const pid = vToP.get(l.variant_id);
        if (l.channel_sku) index.set(`${l.channel}|${pid}|${l.channel_sku}`, l.variant_id);
        if (l.channel_variant_id) index.set(`${l.channel}|${pid}|${l.channel_variant_id}`, l.variant_id);
      }
      const resolve = (o: any): { key: string; name: string; cost: number | null } => {
        const vid = o.product_id ? index.get(`${o.platform}|${o.product_id}|${o.sku}`) : undefined;
        if (vid) return { key: vid, name: vlabel.get(vid) ?? o.item_name ?? "Unknown", cost: variantCost.get(vid) ?? null };
        return { key: `${o.product_id ?? "np"}::${o.sku ?? o.item_name ?? "?"}`, name: o.item_name ?? "Unknown", cost: (o.product_id && productCost.get(o.product_id)) || null };
      };

      const agg = new Map<string, { variant_key: string; item_name: string; sku: string | null; total_quantity: number; total_revenue: number; fees: number; cost: number; costKnown: boolean; platforms: Set<string> }>();
      for (const o of orders) {
        const r = resolve(o);
        const qty = o.quantity ?? 0;
        const rev = o.total_price ?? (o.unit_price ?? 0) * qty;
        const f = FEES[o.platform] ?? FEES.squarespace;
        const fee = rev > 0 ? rev * f.pct + f.fixed : 0;
        const e = agg.get(r.key) ?? { variant_key: r.key, item_name: r.name, sku: o.sku ?? null, total_quantity: 0, total_revenue: 0, fees: 0, cost: 0, costKnown: true, platforms: new Set<string>() };
        e.total_quantity += qty;
        e.total_revenue += rev;
        e.fees += fee;
        if (r.cost == null) e.costKnown = false; else e.cost += r.cost * qty;
        e.platforms.add(o.platform ?? "unknown");
        agg.set(r.key, e);
      }

      const rows: TopSeller[] = Array.from(agg.values()).map((a) => ({
        variant_key: a.variant_key,
        item_name: a.item_name,
        sku: a.sku,
        total_quantity: a.total_quantity,
        total_revenue: Math.round(a.total_revenue * 100) / 100,
        fees: Math.round(a.fees * 100) / 100,
        total_profit: a.costKnown ? Math.round((a.total_revenue - a.fees - a.cost) * 100) / 100 : null,
        platforms: Array.from(a.platforms),
      }));
      const val = (x: TopSeller) =>
        sortBy === "revenue" ? x.total_revenue : sortBy === "profit" ? x.total_profit : x.total_quantity;
      rows.sort((a, b) => {
        const va = val(a), vb = val(b);
        // Items with no cost price always go to the bottom of the profit list.
        if (va == null && vb == null) return 0;
        if (va == null) return 1;
        if (vb == null) return -1;
        return order === "asc" ? va - vb : vb - va;
      });
      return limit > 0 ? rows.slice(0, limit) : rows;
    },
  });
}
