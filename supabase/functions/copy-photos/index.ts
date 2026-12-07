// copy-photos: copy photos (e.g. from an eBay listing) onto an existing Squarespace product.
// POST { productId, urls: string[] }  ->  { ok, uploaded, failed }
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, x-client-info",
};
const SQ = "https://api.squarespace.com/1.0";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  try {
    const body = await req.json().catch(() => ({}));
    const productId = String(body.productId ?? "");
    const urls: string[] = Array.isArray(body.urls) ? body.urls.map(String).slice(0, 12) : [];
    if (!/^[0-9a-f]{24}$/i.test(productId) || !urls.length) return json({ error: "productId and urls are required" }, 400);
    // Only copy from eBay's own photo host or Squarespace's CDN.
    if (urls.some((u) => !/^https:\/\/(i\.ebayimg\.com|images\.squarespace-cdn\.com)\//.test(u))) return json({ error: "Only eBay or Squarespace photo URLs are allowed" }, 400);

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data } = await supabase.from("sync_secrets").select("value").eq("key", "squarespace_api_key").maybeSingle();
    const key = data?.value || Deno.env.get("SQUARESPACE_API_KEY");
    if (!key) return json({ error: "Squarespace API key not set" }, 500);

    let uploaded = 0;
    const failed: string[] = [];
    for (const [i, url] of urls.entries()) {
      try {
        const img = await fetch(url);
        if (!img.ok) { failed.push(`${url} (download ${img.status})`); continue; }
        const blob = await img.blob();
        const form = new FormData();
        form.append("file", new File([blob], `photo-${i + 1}.jpg`, { type: blob.type || "image/jpeg" }));
        const up = await fetch(`${SQ}/commerce/products/${productId}/images`, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "User-Agent": "SyncStock/2.0" },
          body: form,
        });
        if (up.ok) uploaded++; else failed.push(`${url} (upload ${up.status}: ${(await up.text()).slice(0, 120)})`);
      } catch (e: any) {
        failed.push(`${url} (${e.message ?? e})`);
      }
    }
    return json({ ok: failed.length === 0, uploaded, failed });
  } catch (e: any) {
    return json({ error: e.message ?? String(e) }, 500);
  }
});
