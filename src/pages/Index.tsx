import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import ConceptLayout, { Range, RANGE_LABEL, rangeSince } from "@/components/ConceptLayout";
import { useTopSellers } from "@/hooks/use-top-sellers";
import { useProducts } from "@/hooks/use-products";
import { useOrders } from "@/hooks/use-orders";
import { useRefunds } from "@/hooks/use-refunds";
import { useCompetitorMap } from "@/hooks/use-competitor-all";
import { useExpiringSoon, useBirthdaysSoon } from "@/hooks/use-members";
import type { ProductWithDetails } from "@/lib/types";
import { FEE_RATES } from "@/hooks/use-sales";
import InventoryTable, { StockTarget, CompTarget } from "@/components/inventory/InventoryTable";
import StockModal from "@/components/modals/StockModal";
import CompModal from "@/components/modals/CompModal";
import PriceModal, { PriceTarget } from "@/components/modals/PriceModal";
import ListModal, { ListModalData } from "@/components/modals/ListModal";

const gbp0 = (n: number) => `£${Math.round(n).toLocaleString("en-GB")}`;
const money = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : `£${Number(n).toFixed(2)}`;

// Build the price/cost editor target for a single variant (same as Inventory uses).
function priceTargetFor(p: ProductWithDetails, v: any): PriceTarget {
  const listings = p.channel_listings.filter((l) => l.variant_id === v.id);
  const ebay = listings.find((l) => l.channel === "ebay");
  const sq = listings.find((l) => l.channel === "squarespace");
  const opt = [v.option1, v.option2].filter(Boolean).join(" / ");
  return {
    variantId: v.id,
    productName: p.name,
    variantLabel: opt || null,
    cost: (typeof v.cost_price === "number" && v.cost_price) || p.cost_price || null,
    ebay: ebay ? { id: ebay.id, price: ebay.channel_price } : null,
    sq: sq ? { id: sq.id, base: sq.sq_base_price ?? sq.channel_price, sale: sq.sq_sale_price ?? null, onSale: sq.sq_on_sale ?? false } : null,
  };
}

const Index = () => {
  const nav = useNavigate();
  const [range, setRange] = useState<Range>("30");
  const since = useMemo(() => rangeSince(range), [range]);
  const since30 = useMemo(() => rangeSince("30"), []);

  const { data: products = [] } = useProducts();
  const { data: orders = [] } = useOrders();
  const { data: refunds = [] } = useRefunds();
  const { data: compMap = {} } = useCompetitorMap();
  const { data: top = [] } = useTopSellers(6, "quantity", { from: since });
  const { data: expiring = [] } = useExpiringSoon(30);
  const { data: birthdays = [] } = useBirthdaysSoon(14);

  // Cost of goods per product (avg of its variant costs, else product cost).
  const prodCost = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of products) {
      const costs = p.variants
        .map((v) => v.cost_price)
        .filter((c): c is number => typeof c === "number" && c > 0);
      if (costs.length) m.set(p.id, costs.reduce((a, b) => a + b, 0) / costs.length);
      else if (typeof p.cost_price === "number") m.set(p.id, p.cost_price);
    }
    return m;
  }, [products]);

  const stats = useMemo(() => {
    let turnover = 0,
      fees = 0,
      cogs = 0;
    for (const o of orders) {
      if (!o.ordered_at || o.ordered_at < since) continue;
      const rev = o.total_price ?? (o.unit_price ?? 0) * (o.quantity ?? 0);
      const r = o.platform === "ebay" ? FEE_RATES.ebay : FEE_RATES.squarespace;
      turnover += rev;
      fees += rev > 0 ? rev * r.pct + r.fixed : 0;
      cogs += (o.product_id ? prodCost.get(o.product_id) ?? 0 : 0) * (o.quantity ?? 0);
    }
    const profit = turnover - fees - cogs;

    const outList: Record<string, any>[] = [];
    const lowList: Record<string, any>[] = [];
    const dearList: Record<string, any>[] = [];
    for (const p of products) {
      for (const v of p.variants) {
        const inv = p.inventory.find((i) => i.variant_id === v.id);
        const stock = inv?.total_stock ?? 0;
        const opt = [v.option1, v.option2].filter(Boolean).join(" / ");
        const nm = opt ? `${p.name} — ${opt}` : p.name;
        const target = priceTargetFor(p, v);
        if (stock <= 0) outList.push({ item: nm, stock, target });
        else if (stock <= 3) lowList.push({ item: nm, stock, target });

        const eb = target.ebay?.price;
        const comp = compMap[v.id];
        if (eb && comp && comp.delivered > 0 && (eb - comp.delivered) / comp.delivered >= 0.06) {
          dearList.push({
            item: nm,
            your: `£${eb.toFixed(2)}`,
            market: `£${comp.delivered.toFixed(2)}`,
            over: `${Math.round(((eb - comp.delivered) / comp.delivered) * 100)}%`,
            target,
            compTarget: { variantId: v.id, productName: nm, query: p.name, yourDelivered: eb },
          });
        }
      }
    }
    return { turnover, profit, outList, lowList, dearList };
  }, [orders, products, compMap, prodCost, since]);

  const soldMap = useMemo(() => {
    const m: Record<string, number> = {};
    for (const o of orders) {
      if (!o.ordered_at || o.ordered_at < since30 || !o.product_id) continue;
      m[o.product_id] = (m[o.product_id] ?? 0) + (o.quantity ?? 0);
    }
    return m;
  }, [orders, since30]);

  const recentOrders = orders.slice(0, 4);
  const recentRefunds = refunds.slice(0, 3);

  const [stockTarget, setStockTarget] = useState<StockTarget | null>(null);
  const [compTarget, setCompTarget] = useState<CompTarget | null>(null);
  const [priceTarget, setPriceTarget] = useState<PriceTarget | null>(null);
  const [drill, setDrill] = useState<ListModalData | null>(null);
  const [compEdit, setCompEdit] = useState<PriceTarget | null>(null);

  // Clicking a drill-down row: close the list first (so nothing stacks behind), then
  // open the competitor view for over-market items, or the price editor otherwise.
  const onDrillRow = (row: Record<string, any>) => {
    setDrill(null);
    if (row.compTarget) {
      setCompEdit(row.target ?? null);
      setCompTarget(row.compTarget);
    } else if (row.target) {
      setPriceTarget(row.target);
    }
  };

  const today = new Date().toISOString().slice(0, 10);
  const openOut = () => setDrill({ title: "Out of stock", filename: `out-of-stock-${today}`, columns: [{ key: "item", label: "Item" }, { key: "stock", label: "Stock", num: true }], rows: stats.outList });
  const openLow = () => setDrill({ title: "Low stock", filename: `low-stock-${today}`, columns: [{ key: "item", label: "Item" }, { key: "stock", label: "Stock", num: true }], rows: stats.lowList });
  const openDear = () => setDrill({ title: "Dearer than market", filename: `dearer-than-market-${today}`, columns: [{ key: "item", label: "Item" }, { key: "your", label: "Your eBay", num: true }, { key: "market", label: "Market delivered", num: true }, { key: "over", label: "Over by", num: true }], rows: stats.dearList });

  return (
    <ConceptLayout title="Dashboard" subtitle="Overview of everything" range={range} onRange={setRange}>
      <div className="grid5">
        <div className="card">
          <div className="lbl">Turnover ({range === "yr" ? "year" : range + "d"})</div>
          <div className="val">{gbp0(stats.turnover)}</div>
        </div>
        <div className="card">
          <div className="lbl">Profit (before P&amp;P)</div>
          <div className="val" style={{ color: stats.profit >= 0 ? "#067a57" : "var(--out)" }}>
            {gbp0(stats.profit)}
          </div>
        </div>
        <div className="card" style={{ cursor: "pointer" }} onClick={openOut}>
          <div className="lbl">
            Out of stock <span className="dot" style={{ background: "var(--out)" }} />
          </div>
          <div className="val" style={{ color: "var(--out)" }}>
            {stats.outList.length}
          </div>
          <span className="link" style={{ fontSize: 11 }}>view &amp; download →</span>
        </div>
        <div className="card" style={{ cursor: "pointer" }} onClick={openLow}>
          <div className="lbl">
            Low stock <span className="dot" style={{ background: "var(--low)" }} />
          </div>
          <div className="val" style={{ color: "var(--low)" }}>
            {stats.lowList.length}
          </div>
          <span className="link" style={{ fontSize: 11 }}>view &amp; download →</span>
        </div>
        <div className="card" style={{ cursor: "pointer" }} onClick={openDear}>
          <div className="lbl">
            Dearer than market <span className="dot" style={{ background: "var(--over)" }} />
          </div>
          <div className="val" style={{ color: "var(--over)" }}>
            {stats.dearList.length}
          </div>
          <span className="link" style={{ fontSize: 11 }}>view &amp; download →</span>
        </div>
      </div>

      {expiring.length > 0 && (
        <div className="panel" style={{ borderColor: "var(--low, #d97706)" }}>
          <h3>
            <span className="dot" style={{ background: "var(--low, #d97706)", marginRight: 8 }} />
            Hook points expiring soon
            <span className="per">{expiring.length} member{expiring.length === 1 ? "" : "s"} within 30 days</span>
            <span className="link" style={{ marginLeft: "auto" }} onClick={() => nav("/members")}>Open members →</span>
          </h3>
          {expiring.slice(0, 8).map((e) => (
            <div className="rank" key={e.member_id}>
              <div className="nm">
                {e.name ?? e.email}
                {e.tier === "little_voyagers" ? <small style={{ color: "var(--muted)" }}> · Little Voyagers</small> : null}
              </div>
              <div className="q">{e.points_balance.toLocaleString()} <small>pts</small></div>
              <div className="q" style={{ color: e.days_left <= 7 ? "var(--out)" : "var(--low, #d97706)", minWidth: 90, textAlign: "right" }}>
                {e.days_left <= 0 ? "due now" : `${e.days_left}d left`}
              </div>
            </div>
          ))}
          {expiring.length > 8 && (
            <div className="rank"><div className="nm" style={{ color: "var(--muted)" }}>+ {expiring.length - 8} more…</div></div>
          )}
        </div>
      )}

      {birthdays.length > 0 && (
        <div className="panel" style={{ borderColor: "var(--brand, #0397b2)" }}>
          <h3>
            <span className="dot" style={{ background: "var(--brand, #0397b2)", marginRight: 8 }} />
            Birthdays coming up
            <span className="per">{birthdays.length} member{birthdays.length === 1 ? "" : "s"} within 2 weeks</span>
            <span className="link" style={{ marginLeft: "auto" }} onClick={() => nav("/members")}>Open members →</span>
          </h3>
          {birthdays.map((b) => (
            <div className="rank" key={b.member_id}>
              <div className="nm">
                {b.child_name || b.name || b.email}
                {b.child_name && b.name && b.child_name !== b.name ? <small style={{ color: "var(--muted)" }}> · {b.name}</small> : null}
                {b.tier === "little_voyagers" ? <small style={{ color: "var(--muted)" }}> · Little Voyagers</small> : null}
                {b.photo_consent === false ? <small style={{ color: "var(--muted)" }}> · no photos</small> : null}
              </div>
              <div className="q">turns {b.turning}</div>
              <div className="q" style={{ minWidth: 70, textAlign: "right" }}>
                {new Date(b.next_birthday + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
              </div>
              <div className="q" style={{ color: b.days_left <= 3 ? "var(--out)" : "var(--brand, #0397b2)", minWidth: 90, textAlign: "right" }}>
                {b.days_left === 0 ? "today" : b.days_left === 1 ? "tomorrow" : `${b.days_left}d to go`}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="panel">
        <h3>
          Top sellers <span className="per">{RANGE_LABEL[range]}</span>
          <span className="link" style={{ marginLeft: "auto" }} onClick={() => nav("/top-sellers")}>
            See all
          </span>
        </h3>
        {top.length === 0 ? (
          <div className="empty">No sales in this period.</div>
        ) : (
          top.map((t, i) => (
            <div className="rank" key={t.variant_key}>
              <div className="n">{i + 1}</div>
              <div className="nm">{t.item_name}</div>
              <div className="q">
                {t.total_quantity} <small>sold</small>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="panel">
        <h3>
          Recent orders{" "}
          <span className="link" style={{ marginLeft: "auto" }} onClick={() => nav("/orders")}>
            View all →
          </span>
        </h3>
        {recentOrders.length === 0 ? (
          <div className="empty">No orders yet.</div>
        ) : (
          recentOrders.map((o) => (
            <div className="rank" key={o.id}>
              <span className={`plat ${o.platform === "ebay" ? "eb" : "sq"}`}>
                {o.platform === "ebay" ? "eBay" : "SQ"}
              </span>
              <div className="nm">{o.item_name ?? o.sku}</div>
              <div className="q">{money(o.total_price)}</div>
            </div>
          ))
        )}
      </div>

      <div className="panel">
        <h3>
          Recent refunds &amp; returns{" "}
          <span className="per" style={{ marginLeft: "auto" }}>
            <span className="link" onClick={() => nav("/refunds")}>
              View all →
            </span>
          </span>
        </h3>
        {recentRefunds.length === 0 ? (
          <div className="empty">No refunds yet.</div>
        ) : (
          recentRefunds.map((r) => (
            <div className="rank" key={r.id}>
              <span className={`plat ${r.platform === "ebay" ? "eb" : "sq"}`}>
                {r.platform === "ebay" ? "eBay" : "SQ"}
              </span>
              <div className="nm">{r.item_name}</div>
              <div className="q" style={{ color: "#be123c" }}>
                -{money(r.amount)}
              </div>
              {r.restocked ? (
                <span className="badge on">restocked</span>
              ) : (
                <span className="badge off">written off</span>
              )}
            </div>
          ))
        )}
      </div>

      <div className="thead-wrap">
        <div className="cap">
          <h3>Inventory by brand</h3>
          <div className="legend">
            <span>
              <span className="tag sq" style={{ fontSize: 9 }}>
                SQ
              </span>{" "}
              website
            </span>
            <span>
              <span className="tag eb" style={{ fontSize: 9 }}>
                eB
              </span>{" "}
              eBay vs others' delivered
            </span>
            <span style={{ color: "var(--over)" }}>▲ dearer</span>
            <span className="link" onClick={() => nav("/inventory")}>
              Open inventory →
            </span>
          </div>
        </div>
        <InventoryTable
          products={products}
          soldMap={soldMap}
          compMap={compMap}
          onStock={setStockTarget}
          onComp={setCompTarget}
          onPrice={setPriceTarget}
        />
      </div>

      <div className="note">
        Dashboard is the quick view of everything. Each section also has its own page in the sidebar
        if you want to focus on just that.
      </div>

      <StockModal target={stockTarget} onClose={() => setStockTarget(null)} />
      <CompModal
        target={compTarget}
        onClose={() => setCompTarget(null)}
        onEditPrice={compEdit ? () => { setCompTarget(null); setPriceTarget(compEdit); } : undefined}
      />
      <PriceModal target={priceTarget} onClose={() => setPriceTarget(null)} />
      <ListModal data={drill} onClose={() => setDrill(null)} onRowClick={onDrillRow} />
    </ConceptLayout>
  );
};

export default Index;
