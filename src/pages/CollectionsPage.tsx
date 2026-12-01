import { useEffect, useState } from "react";
import ConceptLayout from "@/components/ConceptLayout";
import {
  useCollections, useCollectionItems, useCollectionSearch, useCollectionAdd, useCollectionRemove,
  useCollectionMove, useCollectionCreate, useCollectionSetActive, CollectionProduct,
} from "@/hooks/use-collections";
import { toast } from "sonner";

// Website collections: pick which products appear on pages like the Christmas gift
// guide. The website page reads the collection live, so changes show within a few minutes.

function money(n: number | null | undefined) {
  return n == null ? "-" : `£${Number(n).toFixed(2)}`;
}
// Same price bands the website page uses.
function band(price: number | null) {
  if (price == null) return "";
  if (price < 10) return "Stocking filler";
  if (price < 25) return "Under £25";
  if (price < 50) return "Under £50";
  return "Bigger present";
}

const CollectionsPage = () => {
  const { data: collections = [], isLoading: loadingCols } = useCollections();
  const [slug, setSlug] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [newTitle, setNewTitle] = useState("");

  useEffect(() => {
    if (!slug && collections.length) setSlug(collections[0].slug);
  }, [collections, slug]);

  const current = collections.find((c) => c.slug === slug) ?? null;
  const { data: items = [], isLoading: loadingItems } = useCollectionItems(slug);
  const { data: results = [], isFetching: searching } = useCollectionSearch(slug, search);

  const add = useCollectionAdd();
  const remove = useCollectionRemove();
  const move = useCollectionMove();
  const create = useCollectionCreate();
  const setActive = useCollectionSetActive();

  const doAdd = async (p: CollectionProduct) => {
    if (!slug) return;
    try { await add.mutateAsync({ slug, sq_product_id: p.sq_product_id, product_id: p.product_id }); toast.success(`Added to ${current?.title ?? "collection"}.`); }
    catch (e: any) { toast.error(e?.message ?? "Couldn't add it."); }
  };
  const doRemove = async (p: CollectionProduct) => {
    if (!slug) return;
    try { await remove.mutateAsync({ slug, sq_product_id: p.sq_product_id }); toast.success("Removed."); }
    catch (e: any) { toast.error(e?.message ?? "Couldn't remove it."); }
  };
  const doMove = async (p: CollectionProduct, dir: -1 | 1) => {
    if (!slug) return;
    try { await move.mutateAsync({ slug, sq_product_id: p.sq_product_id, dir }); }
    catch (e: any) { toast.error(e?.message ?? "Couldn't move it."); }
  };
  const doCreate = async () => {
    const title = newTitle.trim();
    if (!title) return;
    try { const r = await create.mutateAsync({ title }); setNewTitle(""); if (r.slug) setSlug(r.slug); toast.success("Collection created."); }
    catch (e: any) { toast.error(e?.message ?? "Couldn't create it."); }
  };
  const toggleActive = async () => {
    if (!current) return;
    try { await setActive.mutateAsync({ slug: current.slug, active: !current.active }); toast.success(current.active ? "Hidden from the website." : "Showing on the website."); }
    catch (e: any) { toast.error(e?.message ?? "Couldn't change it."); }
  };

  const showSearch = search.trim().length >= 2;
  const inputStyle = { padding: "8px 10px", borderRadius: 10, border: "1px solid var(--line,#eceff4)", background: "#fff", color: "var(--ink,#111827)", fontSize: 13 };

  return (
    <ConceptLayout
      title="Collections"
      subtitle="Choose which products appear on website pages like the Christmas gift guide"
      search={search}
      onSearch={setSearch}
    >
      {/* Collection picker */}
      <div className="thead-wrap" style={{ marginBottom: 16 }}>
        <div className="cap">
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {loadingCols ? <span style={{ color: "var(--muted)", fontSize: 13 }}>Loading…</span> : collections.map((c) => (
              <button key={c.slug} className={`btn ${c.slug === slug ? "primary" : "ghost"}`} style={{ padding: "7px 13px" }} onClick={() => { setSlug(c.slug); setSearch(""); }}>
                {c.title} <span style={{ opacity: .7, fontWeight: 600 }}>({c.count})</span>{!c.active && <span style={{ opacity: .7, fontWeight: 600 }}> · hidden</span>}
              </button>
            ))}
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input placeholder="New collection name" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && doCreate()} style={{ ...inputStyle, width: 190 }} />
            <button className="btn ghost" style={{ padding: "7px 12px" }} disabled={create.isPending || !newTitle.trim()} onClick={doCreate}>Add</button>
          </div>
        </div>
        {current && (
          <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", padding: "12px 20px", fontSize: 13 }}>
            <span className={`pill ${current.active ? "good" : "out"}`}>{current.active ? "Showing on website" : "Hidden from website"}</span>
            <button className="btn ghost" style={{ padding: "6px 12px" }} disabled={setActive.isPending} onClick={toggleActive}>
              {current.active ? "Hide this collection" : "Show this collection"}
            </button>
            <span style={{ color: "var(--muted)" }}>Page code name: <b style={{ color: "var(--ink,#111827)" }}>{current.slug}</b></span>
          </div>
        )}
      </div>

      {/* Search results */}
      {showSearch && (
        <div className="thead-wrap" style={{ marginBottom: 16 }}>
          <div className="cap">
            <h3>Add from your website products</h3>
            <div className="legend">{searching ? "Searching…" : `${results.length} found`}</div>
          </div>
          <table>
            <thead><tr><th>Product</th><th className="num">Website price</th><th className="num">Stock</th><th>Lands in</th><th></th></tr></thead>
            <tbody>
              {!searching && results.length === 0 ? (
                <tr><td colSpan={5} className="empty">No website products match "{search}".</td></tr>
              ) : results.map((p) => (
                <tr key={p.sq_product_id} className="vrow">
                  <td>{p.name}</td>
                  <td className="num">{money(p.price)}</td>
                  <td className="num" style={{ color: p.stock > 0 ? undefined : "var(--over)" }}>{p.stock}</td>
                  <td style={{ color: "var(--muted)", fontSize: 12 }}>{band(p.price)}</td>
                  <td style={{ whiteSpace: "nowrap", textAlign: "right" }}>
                    {p.in_collection ? (
                      <button className="btn ghost" style={{ padding: "6px 12px" }} disabled={remove.isPending} onClick={() => doRemove(p)}>Remove</button>
                    ) : (
                      <button className="btn primary" style={{ padding: "6px 12px" }} disabled={add.isPending || !slug} onClick={() => doAdd(p)}>Add</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Items in the collection */}
      <div className="thead-wrap">
        <div className="cap">
          <h3>{current ? `In ${current.title}` : "Collection"}</h3>
          <div className="legend">{showSearch ? "" : "Search above to find products to add"}</div>
        </div>
        <table>
          <thead><tr><th style={{ width: 70 }}>Order</th><th>Product</th><th className="num">Website price</th><th className="num">Stock</th><th>Lands in</th><th></th></tr></thead>
          <tbody>
            {loadingItems ? (
              <tr><td colSpan={6} className="empty">Loading…</td></tr>
            ) : items.length === 0 ? (
              <tr><td colSpan={6} className="empty">Nothing in this collection yet. Search above to add products.</td></tr>
            ) : items.map((p, i) => (
              <tr key={p.sq_product_id} className="vrow">
                <td style={{ whiteSpace: "nowrap" }}>
                  <button className="btn ghost" style={{ padding: "3px 8px" }} disabled={i === 0 || move.isPending} onClick={() => doMove(p, -1)} aria-label="Move up">↑</button>
                  <button className="btn ghost" style={{ padding: "3px 8px", marginLeft: 4 }} disabled={i === items.length - 1 || move.isPending} onClick={() => doMove(p, 1)} aria-label="Move down">↓</button>
                </td>
                <td>{p.name}</td>
                <td className="num">{money(p.price)}</td>
                <td className="num" style={{ color: p.stock > 0 ? undefined : "var(--over)" }}>
                  {p.stock}{p.stock <= 0 && <div style={{ fontSize: 11 }}>hidden while out of stock</div>}
                </td>
                <td style={{ color: "var(--muted)", fontSize: 12 }}>{band(p.price)}</td>
                <td style={{ textAlign: "right" }}>
                  <button className="btn ghost" style={{ padding: "6px 12px" }} disabled={remove.isPending} onClick={() => doRemove(p)}>Remove</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="note">
        The website page sorts these into price bands by itself (stocking fillers under £10, under £25, under £50
        and bigger presents) and keeps your order within each band. Prices, sale prices, photos and stock come
        live from the website, and anything out of stock is hidden until it's back. Changes show on the
        website within about three minutes. Use <b>Hide this collection</b> when the season's over, so you can
        reuse it next year.
      </div>
    </ConceptLayout>
  );
};

export default CollectionsPage;
