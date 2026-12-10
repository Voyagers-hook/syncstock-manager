import { matchesSearch, searchScore } from "@/lib/search";
import { supabase } from "@/integrations/supabase/client";

// Bundles hold no stock of their own: their stock is worked out from the items they are
// made of (see push-stock). These helpers keep the app from setting a bundle's stock by hand
// and put a returned bundle's items back into stock.

// One choice in a "customer chooses" dropdown. Choices can come from different listings
// (standard line or braid), and each can cost extra on top of the bundle price.
export interface BundleChoice { variantId: string; label: string; on: boolean; extra?: number }

export interface BundleItem {
  variantId: string; // the item, for a fixed item; empty for "customer chooses"
  qty: number;
  label: string; // kept so drafts show the item names without a lookup
  // "fixed": this exact variant goes in every bundle.
  // "choose": the customer picks one item from a dropdown. The choices can be the sizes of one
  // listing, or items from several listings. Each ticked choice becomes part of the options.
  mode?: "fixed" | "choose";
  productId?: string;
  optionName?: string; // the dropdown name the customer sees, e.g. "Line size"
  choices?: BundleChoice[];
}

export const isChoose = (b: BundleItem) => b.mode === "choose";

// What the customer sees for a choice in the dropdown: its name, plus the extra price when
// it costs more, e.g. "SPRO Cheburashka 3g (+£0.75)". eBay and the website don't show a
// price per option, so the extra has to be in the text for the customer to know.
export const choiceText = (c: { label: string; extra?: number }) => {
  const x = Number(c.extra) || 0;
  return x > 0 ? `${c.label.trim()} (+£${x.toFixed(2)})` : c.label.trim();
};

export interface ItemInfo {
  variantId: string;
  productId: string;
  productName: string;
  option: string | null;
  label: string;
  stock: number;
  cost: number | null;
  price: number; // website price, else eBay price
  ebayPrice: number; // 0 if it isn't on eBay
  webPrice: number; // 0 if it isn't on the website
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export async function bundleComponents(variantId: string): Promise<{ component_variant_id: string; quantity: number }[]> {
  const { data } = await db.from("bundle_components").select("component_variant_id, quantity").eq("bundle_variant_id", variantId);
  return data ?? [];
}

export async function assertNotBundle(variantId: string) {
  const comps = await bundleComponents(variantId);
  if (comps.length) {
    throw new Error("This is a bundle, so its stock is worked out from the items in it. Change the stock of those items instead.");
  }
}

// Returned bundle: add each item back (quantity x items returned) and push it, which also
// updates every bundle that uses it. Returns false if the variant isn't a bundle.
export async function restockBundle(variantId: string, qtyReturned: number, note: string, reason: string): Promise<boolean> {
  const comps = await bundleComponents(variantId);
  if (!comps.length) return false;
  const pushes: { variantId: string; stock: number }[] = [];
  for (const c of comps) {
    const { data: inv } = await supabase.from("inventory").select("id, total_stock, product_id").eq("variant_id", c.component_variant_id).maybeSingle();
    if (!inv) continue;
    const oldS = inv.total_stock ?? 0;
    const newS = oldS + qtyReturned * Math.max(1, c.quantity);
    await supabase.from("inventory").update({ total_stock: newS, updated_at: new Date().toISOString() }).eq("id", inv.id);
    await db.from("stock_log").insert({
      variant_id: c.component_variant_id, product_id: inv.product_id, old_stock: oldS, new_stock: newS,
      delta: newS - oldS, source: "return", reason, note: `Part of a returned bundle. ${note}`,
    });
    pushes.push({ variantId: c.component_variant_id, stock: newS });
  }
  for (const x of pushes) await supabase.functions.invoke("push-stock", { body: x });
  return true;
}

// Stock, cost and price for a set of items, read straight from SyncStock.
export async function fetchItemInfo(ids: string[]): Promise<Map<string, ItemInfo>> {
  const out = new Map<string, ItemInfo>();
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return out;
  const [{ data: vs }, { data: inv }, { data: cls }] = await Promise.all([
    db.from("variants").select("id, product_id, option1, cost_price, products(name, cost_price)").in("id", uniq),
    db.from("inventory").select("variant_id, total_stock").in("variant_id", uniq),
    db.from("channel_listings").select("variant_id, channel, channel_price, sq_base_price").in("variant_id", uniq),
  ]);
  const stock = new Map<string, number>((inv ?? []).map((i: { variant_id: string; total_stock: number | null }) => [i.variant_id, Math.max(0, i.total_stock ?? 0)]));
  for (const v of vs ?? []) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ls = (cls ?? []).filter((l: any) => l.variant_id === v.id);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const web = ls.find((l: any) => l.channel === "squarespace");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const eb = ls.find((l: any) => l.channel === "ebay");
    out.set(v.id, {
      variantId: v.id,
      productId: v.product_id,
      productName: v.products?.name ?? "",
      option: v.option1 ?? null,
      label: [v.products?.name, v.option1].filter(Boolean).join(" - "),
      stock: stock.get(v.id) ?? 0,
      cost: v.cost_price ?? v.products?.cost_price ?? null,
      price: Number(web?.sq_base_price ?? web?.channel_price ?? eb?.channel_price ?? 0),
      ebayPrice: Number(eb?.channel_price ?? 0),
      webPrice: Number(web?.sq_base_price ?? web?.channel_price ?? 0),
    });
  }
  return out;
}

// rrp: website prices (eBay where an item isn't on the website). rrpEbay / rrpWeb: what the
// items cost bought separately on each shop, using the other shop's price for an item
// that isn't listed there.
export interface BundleTotals { stock: number; cost: number; costKnown: boolean; rrp: number; rrpEbay: number; rrpWeb: number }

export function totalsFor(items: BundleItem[], info: Map<string, ItemInfo> | undefined): BundleTotals {
  let stock = Infinity, cost = 0, rrp = 0, rrpEbay = 0, rrpWeb = 0, costKnown = true;
  for (const it of items) {
    if (isChoose(it)) continue; // depends on what the customer picks; worked out per option
    const i = info?.get(it.variantId);
    const q = Math.max(1, Math.floor(it.qty || 1));
    stock = Math.min(stock, i ? Math.floor(i.stock / q) : 0);
    if (i?.cost == null) costKnown = false; else cost += i.cost * q;
    rrp += (i?.price ?? 0) * q;
    rrpEbay += (i?.ebayPrice || i?.webPrice || 0) * q;
    rrpWeb += (i?.webPrice || i?.ebayPrice || 0) * q;
  }
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return { stock: items.length && Number.isFinite(stock) ? stock : 0, cost: r2(cost), costKnown, rrp: r2(rrp), rrpEbay: r2(rrpEbay), rrpWeb: r2(rrpWeb) };
}

// Search normal (non-bundle) items by name or SKU, one row per option.
// Every normal (non-bundle) option with its listing name, loaded once and kept for five
// minutes, so searching is instant and can ignore punctuation (see lib/search).
type SearchRow = { variantId: string; productId: string; name: string; option: string | null; sku: string | null };
let searchCache: { at: number; rows: SearchRow[] } | null = null;
async function loadSearchRows(): Promise<SearchRow[]> {
  if (searchCache && Date.now() - searchCache.at < 5 * 60 * 1000) return searchCache.rows;
  const products: { id: string; name: string }[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await db.from("products").select("id, name").eq("is_bundle", false).eq("active", true).range(from, from + 999);
    products.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  const names = new Map(products.map((p) => [p.id, p.name]));
  const rows: SearchRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await db.from("variants").select("id, product_id, option1, internal_sku").range(from, from + 999);
    for (const v of data ?? []) {
      const name = names.get(v.product_id);
      if (name) rows.push({ variantId: v.id, productId: v.product_id, name, option: v.option1, sku: v.internal_sku });
    }
    if (!data || data.length < 1000) break;
  }
  searchCache = { at: Date.now(), rows };
  return rows;
}

export async function searchItems(q: string): Promise<ItemInfo[]> {
  const term = q.trim();
  if (term.length < 2) return [];
  const rows = await loadSearchRows();
  const hits = rows
    .filter((r) => matchesSearch(term, r.name, r.option, r.sku))
    .map((r) => ({ r, score: searchScore(term, `${r.name} ${r.option ?? ""}`) }))
    .sort((a, b) => b.score - a.score || a.r.name.localeCompare(b.r.name) || (a.r.option ?? "").localeCompare(b.r.option ?? "", undefined, { numeric: true }))
    .slice(0, 80)
    .map((x) => x.r.variantId);
  if (!hits.length) return [];
  const info = await fetchItemInfo(hits);
  // Leave out anything that is itself a bundle (some bundles aren't flagged as one).
  const { data: bundleRows } = await db.from("bundle_components").select("bundle_variant_id").in("bundle_variant_id", hits);
  const bundles = new Set((bundleRows ?? []).map((r: { bundle_variant_id: string }) => r.bundle_variant_id));
  return hits.map((id) => info.get(id)).filter((i): i is ItemInfo => !!i && !bundles.has(i.variantId));
}

// Every option of one listing, for "customer chooses".
export async function productVariants(productId: string): Promise<ItemInfo[]> {
  const { data } = await db.from("variants").select("id").eq("product_id", productId).limit(250);
  const info = await fetchItemInfo((data ?? []).map((v: { id: string }) => v.id));
  return [...info.values()].sort((a, b) => (a.option ?? "").localeCompare(b.option ?? "", undefined, { numeric: true }));
}

// A sensible default dropdown name from the option values.
export function guessOptionName(values: string[]): string {
  const all = values.join(" ").toLowerCase();
  if (/\b(xs|s|m|l|xl|xxl|xx-large|x-large|large|medium|small)\b/.test(all)) return "Size";
  if (/\d\s*(mm|kg|lb|lbs|g|m|cm|ft|ml)\b/.test(all)) return "Size";
  if (/(red|blue|green|black|white|orange|yellow|pink|brown|olive|grey|gray|natural|chartreuse|silver|gold)/.test(all)) return "Colour";
  return "Option";
}

// The bundle options made from the "customer chooses" items: one option for every mix of
// ticked choices, each with the exact items that go in it.
export interface GeneratedOption { value: string; specifics: Record<string, string>; components: BundleItem[]; extra: number }
function mergeSame<T extends { variantId: string; qty: number }>(list: T[]): T[] {
  const out: T[] = [];
  for (const c of list) {
    const hit = out.find((o) => o.variantId === c.variantId);
    if (hit) hit.qty = (hit.qty || 1) + (c.qty || 1); else out.push({ ...c });
  }
  return out;
}

export function generateOptions(items: BundleItem[]): { names: string[]; options: GeneratedOption[] } {
  const fixed = items.filter((i) => !isChoose(i) && i.variantId);
  const choose = items.filter(isChoose).map((i) => ({ ...i, choices: (i.choices ?? []).filter((c) => c.on) }));
  const names = choose.map((c, n) => (c.optionName || "").trim() || `Option ${n + 1}`);
  if (!choose.length || choose.some((c) => !c.choices.length)) return { names, options: [] };
  let combos: { specifics: Record<string, string>; comps: BundleItem[]; extra: number }[] = [{ specifics: {}, comps: [], extra: 0 }];
  choose.forEach((c, n) => {
    const next: typeof combos = [];
    for (const combo of combos) for (const ch of c.choices) {
      next.push({ specifics: { ...combo.specifics, [names[n]]: choiceText(ch) }, comps: [...combo.comps, { variantId: ch.variantId, qty: c.qty, label: ch.label, mode: "fixed" }], extra: combo.extra + (Number(ch.extra) || 0) });
      if (next.length > 1000) break;
    }
    combos = next;
  });
  return {
    names,
    options: combos.map((c) => ({
      value: names.map((n) => c.specifics[n]).join(" / "),
      specifics: c.specifics,
      // The same item picked twice (e.g. Garlic and Garlic) becomes one line with qty 2.
      components: mergeSame([...fixed.map((f) => ({ variantId: f.variantId, qty: f.qty, label: f.label, mode: "fixed" as const })), ...c.comps]),
      extra: Math.round(c.extra * 100) / 100,
    })),
  };
}
