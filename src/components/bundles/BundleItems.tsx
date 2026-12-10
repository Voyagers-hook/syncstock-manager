import { useEffect, useState } from "react";
import { toast } from "sonner";
import { choiceText, guessOptionName, isChoose, productVariants, searchItems, totalsFor, type BundleChoice, type BundleItem, type ItemInfo } from "@/lib/bundles";

const gbp = (n: number) => "£" + (Math.round(n * 100) / 100).toFixed(2);

// One bundle's list of items. Each item is either:
//  - Fixed: one exact variant goes in every bundle, or
//  - Customer chooses: a dropdown the buyer picks from. Its choices can be the sizes of one
//    listing or items from different listings (standard line or braid), and any choice can
//    cost extra on top of the bundle price.

// eBay allows 65 characters for each choice in a dropdown.
const MAX_CHOICE = 65;
// A short default name for a choice: the size/flavour if it has one, else the first few
// words of the listing title, cut at a word so it stays under eBay's limit.
function shortName(text: string, max = 40): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return (sp > 15 ? cut.slice(0, sp) : cut).replace(/[\s,\-–]+$/, "");
}

// Extra price box. Keeps what you type as text (so "0.", "0.7" and "0.75" all work) and
// passes the number up as you go. Blank or 0 means no extra.
function ExtraInput({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [text, setText] = useState(value ? String(value) : "");
  useEffect(() => {
    // Follow outside changes (a draft loading), but leave half-typed text alone.
    if ((Number(text) || 0) !== (value || 0)) setText(value ? String(value) : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      inputMode="decimal"
      value={text}
      placeholder="+£0.00"
      onChange={(e) => {
        let t = e.target.value.replace(/[^0-9.]/g, "");
        const dot = t.indexOf(".");
        if (dot >= 0) t = t.slice(0, dot + 1) + t.slice(dot + 1).replace(/\./g, "").slice(0, 2);
        setText(t);
        const n = Number(t);
        onChange(Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0);
      }}
      onBlur={() => { const n = Number(text); setText(Number.isFinite(n) && n > 0 ? n.toFixed(2) : ""); }}
      aria-label="Extra price for this choice"
    />
  );
}

// Search box for adding another item to a "customer chooses" dropdown.
function ChoiceAdder({ onPick, have }: { onPick: (rows: ItemInfo[]) => void; have: Set<string> }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<ItemInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState("");
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setResults([]); return; }
    let live = true;
    setBusy(true);
    const t = setTimeout(async () => {
      try {
        const r = await searchItems(term);
        if (live) setResults(r);
      } finally {
        if (live) setBusy(false);
      }
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  const groups: { productId: string; productName: string; rows: ItemInfo[] }[] = [];
  for (const r of results) {
    let g = groups.find((x) => x.productId === r.productId);
    if (!g) { g = { productId: r.productId, productName: r.productName, rows: [] }; groups.push(g); }
    g.rows.push(r);
  }
  // Adds every option of a listing, not only the ones the search matched.
  const addAll = async (productId: string) => {
    setLoading(productId);
    try {
      const vars = await productVariants(productId);
      onPick(vars);
    } catch (e) {
      toast.error((e as Error).message || "Couldn't load that listing's options.");
    } finally {
      setLoading("");
    }
  };
  const rowStyle = { display: "flex", width: "100%", justifyContent: "space-between", gap: 12, padding: "8px 12px 8px 20px", border: 0, background: "none", textAlign: "left" as const, cursor: "pointer", font: "inherit", fontSize: 13 };
  return (
    <div className="fld" style={{ margin: "10px 0 0" }}>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Add items to this dropdown (any words from the name, or the SKU)" />
      {q.trim().length >= 2 && (
        <div style={{ marginTop: 6, maxHeight: "min(60vh, 560px)", overflowY: "auto", background: "#fff", border: "1px solid var(--line)", borderRadius: 10, boxShadow: "0 4px 14px rgba(0,0,0,.06)" }}>
          {busy && !results.length && <div className="note" style={{ margin: 10 }}>Searching…</div>}
          {!busy && !results.length && <div className="note" style={{ margin: 10 }}>Nothing found for "{q.trim()}".</div>}
          {results.length > 0 && (
            <div style={{ position: "sticky", top: 0, zIndex: 1, display: "flex", justifyContent: "space-between", padding: "6px 12px", background: "#fff", borderBottom: "1px solid #f1f3f7", fontSize: 12, color: "var(--muted)" }}>
              <span>{results.length} found. Click items to add them, the list stays open.</span>
              <button type="button" onClick={() => setQ("")} style={{ border: 0, background: "none", cursor: "pointer", color: "var(--muted)", font: "inherit" }}>Done</button>
            </div>
          )}
          {groups.map((g) => {
            const left = g.rows.filter((r) => !have.has(r.variantId)).length;
            return (
              <div key={g.productId} style={{ borderTop: "1px solid #f1f3f7" }}>
                <button
                  type="button"
                  disabled={loading === g.productId}
                  onClick={() => addAll(g.productId)}
                  style={{ display: "flex", width: "100%", justifyContent: "space-between", gap: 12, padding: "8px 12px", border: 0, background: "#f7f9fc", textAlign: "left", cursor: "pointer", font: "inherit", fontSize: 13, fontWeight: 650 }}
                >
                  <span>{g.productName}</span>
                  <span style={{ whiteSpace: "nowrap", color: "var(--accent, #0097b2)" }}>
                    {loading === g.productId ? "Adding…" : left === 0 && g.rows.length ? "All added" : "+ Add the whole range"}
                  </span>
                </button>
                {g.rows.map((r) => {
                  const added = have.has(r.variantId);
                  return (
                    <button key={r.variantId} type="button" disabled={added} onClick={() => onPick([r])} style={{ ...rowStyle, cursor: added ? "default" : "pointer", opacity: added ? 0.5 : 1 }}>
                      <span>{added ? "✓ " : ""}{r.option || r.label}</span>
                      <span style={{ whiteSpace: "nowrap", color: r.stock > 0 ? "var(--muted)" : "var(--out)" }}>{added ? "added" : `${r.stock} in stock${r.price ? ` · ${gbp(r.price)}` : ""}`}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
export function BundleItems({
  items, onChange, info, heading, allowChoose = false, hideTotals = false,
}: {
  items: BundleItem[];
  onChange: (items: BundleItem[]) => void;
  info?: Map<string, ItemInfo>;
  heading?: string;
  allowChoose?: boolean;
  hideTotals?: boolean;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<ItemInfo[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setResults([]); return; }
    let live = true;
    setBusy(true);
    const t = setTimeout(async () => {
      try {
        const r = await searchItems(term);
        if (live) setResults(r);
      } finally {
        if (live) setBusy(false);
      }
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [q]);

  const close = () => { setQ(""); setResults([]); };

  const addFixed = (r: ItemInfo) => {
    const at = items.findIndex((x) => !isChoose(x) && x.variantId === r.variantId);
    if (at >= 0) onChange(items.map((x, i) => (i === at ? { ...x, qty: x.qty + 1 } : x)));
    else onChange([...items, { variantId: r.variantId, qty: 1, label: r.label, mode: "fixed" }]);
    close();
  };

  const addChoose = async (productId: string, productName: string) => {
    if (items.some((x) => isChoose(x) && x.productId === productId)) { toast.message("That listing is already in the bundle."); return close(); }
    try {
      const vars = await productVariants(productId);
      if (vars.length < 2) { toast.message("That listing only has one option, so it's been added as a fixed item."); if (vars[0]) addFixed(vars[0]); return; }
      const used = new Map<string, number>();
      const choices = vars.map((v) => {
        let label = v.option ? v.option.trim() : shortName(v.label);
        const n = (used.get(label) ?? 0) + 1;
        used.set(label, n);
        if (n > 1) label = `${label} (${n})`;
        return { variantId: v.variantId, label, on: true };
      });
      const taken = new Set(items.filter(isChoose).map((x) => (x.optionName || "").toLowerCase()));
      let name = guessOptionName(choices.map((c) => c.label));
      if (taken.has(name.toLowerCase())) name = `${productName.split(" ").slice(0, 2).join(" ")} ${name.toLowerCase()}`;
      onChange([...items, { variantId: "", qty: 1, label: productName, mode: "choose", productId, optionName: name, choices }]);
    } catch (e) {
      toast.error((e as Error).message || "Couldn't load that listing's options.");
    }
    close();
  };

  // An empty dropdown, filled with items from any listings using its own search box.
  const addEmptyChoice = () => {
    const taken = new Set(items.filter(isChoose).map((x) => (x.optionName || "").toLowerCase()));
    let n = 1;
    while (taken.has(`choice ${n}`)) n++;
    onChange([...items, { variantId: "", qty: 1, label: "Customer chooses", mode: "choose", optionName: `Choice ${n}`, choices: [] }]);
  };

  // Group search results by listing so "whole listing" can be offered once per listing.
  const groups: { productId: string; productName: string; rows: ItemInfo[] }[] = [];
  for (const r of results) {
    let g = groups.find((x) => x.productId === r.productId);
    if (!g) { g = { productId: r.productId, productName: r.productName, rows: [] }; groups.push(g); }
    g.rows.push(r);
  }

  const t = totalsFor(items, info);
  const cols = "minmax(200px,1fr) 64px 70px 80px 100px 40px";
  const fixedRows = items.map((it, i) => ({ it, i })).filter(({ it }) => !isChoose(it));
  const chooseRows = items.map((it, i) => ({ it, i })).filter(({ it }) => isChoose(it));
  const upd = (i: number, patch: Partial<BundleItem>) => onChange(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const qtyInput = (it: BundleItem, i: number) => (
    <input
      inputMode="numeric"
      value={String(it.qty)}
      onChange={(e) => upd(i, { qty: Math.max(1, Math.floor(Number(e.target.value.replace(/\D/g, "")) || 1)) })}
      aria-label="Quantity in the bundle"
    />
  );

  return (
    <div style={{ marginBottom: 14 }}>
      {heading && <div style={{ fontWeight: 700, marginBottom: 6 }}>{heading}</div>}

      {fixedRows.length > 0 && (
        <div className="cl-vars">
          <div className="cl-var head" style={{ gridTemplateColumns: cols, minWidth: 560 }}>
            <span>Fixed item</span><span>Qty</span><span>In stock</span><span>Cost</span><span>Sells at</span><span />
          </div>
          {fixedRows.map(({ it, i }) => {
            const inf = info?.get(it.variantId);
            const short = inf ? inf.stock < Math.max(1, it.qty) : false;
            return (
              <div className="cl-var" key={it.variantId + i} style={{ gridTemplateColumns: cols, minWidth: 560 }}>
                <span style={{ fontSize: 13 }}>{inf?.label || it.label}</span>
                {qtyInput(it, i)}
                <span style={{ fontSize: 13, color: short ? "var(--out)" : undefined, fontWeight: short ? 700 : undefined }}>{inf ? inf.stock : "-"}</span>
                <span style={{ fontSize: 13 }}>{inf?.cost != null ? gbp(inf.cost * it.qty) : "Not set"}</span>
                <span style={{ fontSize: 12 }}>{inf ? <>{inf.ebayPrice ? `eBay ${gbp(inf.ebayPrice * it.qty)}` : "Not on eBay"}<br />{inf.webPrice ? `Web ${gbp(inf.webPrice * it.qty)}` : "Not on web"}</> : "-"}</span>
                <button className="btn ghost" aria-label="Remove item" onClick={() => onChange(items.filter((_, j) => j !== i))}>×</button>
              </div>
            );
          })}
        </div>
      )}

      {chooseRows.map(({ it, i }) => {
        const choices = it.choices ?? [];
        const on = choices.filter((c) => c.on).length;
        const setChoices = (next: BundleChoice[]) => upd(i, { choices: next });
        const editChoice = (k: number, patch: Partial<BundleChoice>) => setChoices(choices.map((x, m) => (m === k ? { ...x, ...patch } : x)));
        const labels = choices.filter((c) => c.on).map((c) => choiceText(c).toLowerCase());
        const dupes = labels.length !== new Set(labels).size;
        const blank = choices.some((c) => c.on && !c.label.trim());
        const long = choices.some((c) => c.on && choiceText(c).length > MAX_CHOICE);
        return (
          <div key={(it.productId ?? "") + i} className="cl-vars" style={{ padding: 12 }}>
            <div style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap", marginBottom: 10 }}>
              <div style={{ flex: "1 1 220px" }}>
                <div style={{ fontWeight: 700, fontSize: 13 }}>{it.productId ? it.label : "Customer chooses"}</div>
                <small style={{ color: "var(--muted)" }}>Customer picks one · {on} of {choices.length} offered</small>
              </div>
              <div className="fld" style={{ margin: 0, width: 180 }}>
                <label>Dropdown name</label>
                <input value={it.optionName ?? ""} onChange={(e) => upd(i, { optionName: e.target.value })} placeholder="e.g. Line" />
              </div>
              <div className="fld" style={{ margin: 0, width: 70 }}>
                <label>Qty</label>
                {qtyInput(it, i)}
              </div>
              <button className="btn ghost" aria-label="Remove dropdown" onClick={() => onChange(items.filter((_, j) => j !== i))}>×</button>
            </div>
            {choices.length > 0 && (
              <div style={{ display: "grid", gridTemplateColumns: "28px minmax(140px,1fr) minmax(160px,1.2fr) 90px 28px", gap: 6, alignItems: "center", fontSize: 12.5 }}>
                <span /><span style={{ color: "var(--muted)" }}>Customer sees</span><span style={{ color: "var(--muted)" }}>Item taken from stock</span><span style={{ color: "var(--muted)" }}>Extra price</span><span />
                {choices.map((c, k) => {
                  const inf = info?.get(c.variantId);
                  return (
                    <div key={c.variantId} style={{ display: "contents", opacity: c.on ? 1 : 0.55 }}>
                      <input type="checkbox" checked={c.on} onChange={(e) => editChoice(k, { on: e.target.checked })} aria-label="Offer this choice" />
                      <div>
                        <input
                          value={c.label}
                          onChange={(e) => editChoice(k, { label: e.target.value })}
                          placeholder="e.g. Braided line"
                          style={choiceText(c).length > MAX_CHOICE ? { borderColor: "var(--out)" } : undefined}
                        />
                        {(c.extra ?? 0) > 0 && (
                          <small style={{ color: "var(--muted)", display: "block" }}>Customer sees: {choiceText(c)}</small>
                        )}
                        {choiceText(c).length > MAX_CHOICE && (
                          <small style={{ color: "var(--out)", display: "block" }}>{choiceText(c).length} characters with the price. eBay allows {MAX_CHOICE}, so shorten it.</small>
                        )}
                      </div>
                      <span style={{ color: inf && inf.stock < it.qty ? "var(--out)" : "var(--muted)" }}>
                        {inf ? `${inf.label} · ${inf.stock} in stock · cost ${inf.cost != null ? gbp(inf.cost * it.qty) : "not set"} · eBay ${inf.ebayPrice ? gbp(inf.ebayPrice * it.qty) : "not listed"} · web ${inf.webPrice ? gbp(inf.webPrice * it.qty) : "not listed"}` : "Loading…"}
                      </span>
                      <ExtraInput value={c.extra ?? 0} onChange={(n) => editChoice(k, { extra: n })} />
                      <button className="btn ghost" aria-label="Remove choice" onClick={() => setChoices(choices.filter((_, m) => m !== k))}>×</button>
                    </div>
                  );
                })}
              </div>
            )}
            {(dupes || blank || long) && <div className="lt-note warn" style={{ marginTop: 8 }}>{blank ? "Give every choice a name the customer will see." : long ? `A choice name is over ${MAX_CHOICE} characters. Shorten it in the "Customer sees" box.` : "Two choices have the same name. Rename one so the customer can tell them apart."}</div>}
            <ChoiceAdder
              have={new Set(choices.map((c) => c.variantId))}
              onPick={(rows) => {
                const next = [...choices];
                let added = 0;
                for (const r of rows) {
                  if (next.some((c) => c.variantId === r.variantId)) continue;
                  let label = shortName(r.option || r.productName || r.label);
                  if (next.some((c) => c.label.trim().toLowerCase() === label.toLowerCase())) label = shortName(r.label, MAX_CHOICE);
                  next.push({ variantId: r.variantId, label, on: true, extra: 0 });
                  added++;
                }
                if (!added) { toast.message(rows.length > 1 ? "Everything in that range is already in this dropdown." : "That item is already in this dropdown."); return; }
                if (rows.length > 1) toast.success(`Added ${added} item${added === 1 ? "" : "s"} to the dropdown.`);
                // A dropdown made from several listings no longer belongs to one listing.
                const mixed = rows.some((r) => it.productId && r.productId !== it.productId);
                upd(i, { choices: next, ...(mixed ? { productId: undefined } : {}) });
              }}
            />
            <small style={{ display: "block", color: "var(--muted)", marginTop: 6 }}>
              The extra price is added to the bundle price for that choice, on eBay and the website, and shown in the dropdown, for example "(+£0.75)".
            </small>
          </div>
        );
      })}

      {allowChoose && (
        <button type="button" className="btn ghost" style={{ marginBottom: 8 }} onClick={addEmptyChoice}>
          + Add a choice for the customer (e.g. standard line or braid)
        </button>
      )}

      <div className="fld" style={{ marginBottom: 8 }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your stock to add an item (any words from the name, or the SKU)" />
        {q.trim().length >= 2 && (
          <div
            style={{
              marginTop: 6, maxHeight: "min(60vh, 560px)", overflowY: "auto",
              background: "#fff", border: "1px solid var(--line)", borderRadius: 10, boxShadow: "0 4px 14px rgba(0,0,0,.06)",
            }}
          >
            {busy && !results.length && <div className="note" style={{ margin: 10 }}>Searching…</div>}
            {!busy && !results.length && <div className="note" style={{ margin: 10 }}>Nothing found for "{q.trim()}". Try fewer or different words.</div>}
            {results.length > 0 && (
              <div style={{ position: "sticky", top: 0, zIndex: 1, display: "flex", justifyContent: "space-between", padding: "6px 12px", background: "#fff", borderBottom: "1px solid #f1f3f7", fontSize: 12, color: "var(--muted)" }}>
                <span>{results.length} found{results.length >= 80 ? " (showing the best 80, add a word to narrow it down)" : ""}</span>
                <button type="button" onClick={() => setQ("")} style={{ border: 0, background: "none", cursor: "pointer", color: "var(--muted)", font: "inherit" }}>Close</button>
              </div>
            )}
            {groups.map((g) => (
              <div key={g.productId} style={{ borderTop: "1px solid #f1f3f7" }}>
                {allowChoose && g.rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => addChoose(g.productId, g.productName)}
                    style={{ display: "flex", width: "100%", justifyContent: "space-between", gap: 12, padding: "8px 12px", border: 0, background: "#f7f9fc", textAlign: "left", cursor: "pointer", font: "inherit", fontSize: 13, fontWeight: 650 }}
                  >
                    <span>{g.productName}</span>
                    <span style={{ whiteSpace: "nowrap", color: "var(--accent, #0097b2)" }}>Whole listing, customer chooses ({g.rows.length})</span>
                  </button>
                )}
                {g.rows.map((r) => (
                  <button
                    key={r.variantId}
                    type="button"
                    onClick={() => addFixed(r)}
                    style={{ display: "flex", width: "100%", justifyContent: "space-between", gap: 12, padding: "8px 12px 8px 20px", border: 0, background: "none", textAlign: "left", cursor: "pointer", font: "inherit", fontSize: 13 }}
                  >
                    <span>{r.label}</span>
                    <span style={{ whiteSpace: "nowrap", color: r.stock > 0 ? "var(--muted)" : "var(--out)" }}>
                      {r.stock} in stock{r.price ? ` · ${gbp(r.price)}` : ""}
                    </span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>

      {!hideTotals && fixedRows.length > 0 && (
        <div className="cl-profit">
          <div><span>Bundles you can make</span><b className={t.stock > 0 ? "plain" : "neg"}>{t.stock}</b></div>
          <div><span>Cost of the items{t.costKnown ? "" : " (some costs not set)"}</span><b className="plain">{gbp(t.cost)}</b></div>
          <div><span>Items bought separately on eBay</span><b className="plain">{gbp(t.rrpEbay)}</b></div>
          <div><span>Items bought separately on the website</span><b className="plain">{gbp(t.rrpWeb)}</b></div>
        </div>
      )}
    </div>
  );
}
