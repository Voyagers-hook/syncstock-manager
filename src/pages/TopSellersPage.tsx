import { useMemo, useState } from "react";
import DashboardSidebar from "@/components/DashboardSidebar";
import { useTopSellers, TopSellerSort } from "@/hooks/use-top-sellers";
import { Badge } from "@/components/ui/badge";
import { Loader2, Trophy } from "lucide-react";

const SORTS: { key: TopSellerSort; label: string }[] = [
  { key: "quantity", label: "Units sold" },
  { key: "revenue", label: "Sales £" },
  { key: "profit", label: "Profit £" },
];
const SHOW: { n: number; label: string }[] = [
  { n: 25, label: "25" },
  { n: 50, label: "50" },
  { n: 100, label: "100" },
  { n: 0, label: "All" },
];
const PERIODS: { key: string; label: string; days: number | null }[] = [
  { key: "30", label: "30 days", days: 30 },
  { key: "90", label: "90 days", days: 90 },
  { key: "365", label: "12 months", days: 365 },
  { key: "all", label: "All time", days: null },
];

const gbp = (n: number) => `${n < 0 ? "-" : ""}£${Math.abs(n).toFixed(2)}`;

function Toggle<T extends string | number>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="flex items-center gap-1 bg-muted rounded-lg p-1">
      {options.map((o) => (
        <button
          key={String(o.value)}
          onClick={() => onChange(o.value)}
          className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
            value === o.value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const TopSellersPage = () => {
  const [sortBy, setSortBy] = useState<TopSellerSort>("quantity");
  const [show, setShow] = useState<number>(25);
  const [period, setPeriod] = useState<string>("90");

  const from = useMemo(() => {
    const days = PERIODS.find((p) => p.key === period)?.days;
    if (!days) return null;
    const d = new Date();
    d.setDate(d.getDate() - days);
    return d.toISOString();
  }, [period]);

  const { data: sellers = [], isLoading, error } = useTopSellers(show, sortBy, { from });

  const totals = useMemo(() => {
    let units = 0, sales = 0, profit = 0, missing = 0;
    for (const s of sellers) {
      units += s.total_quantity;
      sales += s.total_revenue;
      if (s.total_profit == null) missing++; else profit += s.total_profit;
    }
    return { units, sales, profit, missing };
  }, [sellers]);

  const periodLabel = PERIODS.find((p) => p.key === period)?.label.toLowerCase();
  const sortLabel = SORTS.find((s) => s.key === sortBy)?.label.toLowerCase();

  const strong = (k: TopSellerSort) => (sortBy === k ? "text-foreground" : "text-muted-foreground");

  return (
    <div className="min-h-screen bg-background">
      <DashboardSidebar />
      <main className="ml-60 p-8">
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <Trophy className="w-6 h-6 text-warning" />
            <div>
              <h1 className="text-2xl font-bold text-foreground tracking-tight">Top sellers</h1>
              <p className="text-sm text-muted-foreground mt-1">
                {show ? `Top ${show}` : "Every item sold"} by {sortLabel}, {period === "all" ? "all time" : `last ${periodLabel}`}, eBay and website combined
              </p>
            </div>
          </div>
        </div>

        <div className="mb-6 flex flex-wrap items-center gap-3">
          <Toggle<TopSellerSort> options={SORTS.map((s) => ({ value: s.key, label: s.label }))} value={sortBy} onChange={setSortBy} />
          <Toggle<string> options={PERIODS.map((p) => ({ value: p.key, label: p.label }))} value={period} onChange={setPeriod} />
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Show</span>
            <Toggle<number> options={SHOW.map((s) => ({ value: s.n, label: s.label }))} value={show} onChange={setShow} />
          </div>
        </div>

        {isLoading && (
          <div className="flex items-center justify-center p-12">
            <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
            <span className="ml-2 text-muted-foreground">Loading sales data…</span>
          </div>
        )}

        {error && <div className="bg-card rounded-xl border p-12 text-center text-destructive">Failed to load sales data.</div>}

        {!isLoading && !error && sellers.length === 0 && (
          <div className="bg-card rounded-xl border p-12 text-center text-muted-foreground">No sales in this period.</div>
        )}

        {!isLoading && !error && sellers.length > 0 && (
          <>
            <div className="mb-4 grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="bg-card rounded-xl border p-4">
                <div className="text-xs uppercase tracking-wider text-muted-foreground">Items listed</div>
                <div className="text-xl font-bold text-foreground mt-1">{sellers.length}</div>
              </div>
              <div className="bg-card rounded-xl border p-4">
                <div className="text-xs uppercase tracking-wider text-muted-foreground">Units sold</div>
                <div className="text-xl font-bold text-foreground mt-1">{totals.units}</div>
              </div>
              <div className="bg-card rounded-xl border p-4">
                <div className="text-xs uppercase tracking-wider text-muted-foreground">Sales</div>
                <div className="text-xl font-bold text-foreground mt-1">{gbp(totals.sales)}</div>
              </div>
              <div className="bg-card rounded-xl border p-4">
                <div className="text-xs uppercase tracking-wider text-muted-foreground">Profit</div>
                <div className="text-xl font-bold mt-1" style={{ color: totals.profit < 0 ? "#c0392b" : "#067a57" }}>{gbp(totals.profit)}</div>
                {totals.missing > 0 && <div className="text-xs text-muted-foreground mt-1">{totals.missing} item{totals.missing === 1 ? "" : "s"} with no cost price left out</div>}
              </div>
            </div>

            <div className="bg-card rounded-xl border animate-fade-in">
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b bg-muted/50">
                      <th className="text-center text-xs font-medium text-muted-foreground uppercase tracking-wider px-4 py-3 w-12">#</th>
                      <th className="text-left text-xs font-medium text-muted-foreground uppercase tracking-wider px-5 py-3">Item</th>
                      <th className="text-center text-xs font-medium text-muted-foreground uppercase tracking-wider px-5 py-3">Units</th>
                      <th className="text-right text-xs font-medium text-muted-foreground uppercase tracking-wider px-5 py-3">Sales</th>
                      <th className="text-right text-xs font-medium text-muted-foreground uppercase tracking-wider px-5 py-3">Profit</th>
                      <th className="text-right text-xs font-medium text-muted-foreground uppercase tracking-wider px-5 py-3">Margin</th>
                      <th className="text-center text-xs font-medium text-muted-foreground uppercase tracking-wider px-5 py-3">Sold on</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sellers.map((s, idx) => {
                      const margin = s.total_profit != null && s.total_revenue > 0 ? (s.total_profit / s.total_revenue) * 100 : null;
                      const pc = s.total_profit == null ? undefined : s.total_profit < 0 ? "#c0392b" : margin! < 20 ? "#b9770e" : "#067a57";
                      return (
                        <tr key={s.variant_key} className="border-b last:border-b-0 hover:bg-muted/30 transition-colors">
                          <td className="px-4 py-3 text-center">
                            <span className={`text-sm font-bold ${idx < 3 ? "text-warning" : "text-muted-foreground"}`}>{idx + 1}</span>
                          </td>
                          <td className="px-5 py-3 min-w-[300px]">
                            <div className="text-sm font-medium text-foreground whitespace-normal">{s.item_name}</div>
                            {s.sku && <div className="text-xs font-mono text-muted-foreground mt-0.5">{s.sku}</div>}
                          </td>
                          <td className="px-5 py-3 text-center"><span className={`text-sm font-semibold ${strong("quantity")}`}>{s.total_quantity}</span></td>
                          <td className="px-5 py-3 text-right"><span className={`text-sm font-semibold ${strong("revenue")}`}>{gbp(s.total_revenue)}</span></td>
                          <td className="px-5 py-3 text-right">
                            {s.total_profit == null ? (
                              <span className="text-xs text-muted-foreground">No cost price</span>
                            ) : (
                              <span className="text-sm font-semibold" style={{ color: sortBy === "profit" ? pc : undefined }}>{gbp(s.total_profit)}</span>
                            )}
                          </td>
                          <td className="px-5 py-3 text-right">
                            <span className="text-sm" style={{ color: pc }}>{margin == null ? "" : `${margin.toFixed(0)}%`}</span>
                          </td>
                          <td className="px-5 py-3 text-center">
                            <div className="flex items-center justify-center gap-1">
                              {s.platforms.includes("ebay") && <Badge variant="outline" className="text-xs">eBay</Badge>}
                              {s.platforms.includes("squarespace") && <Badge variant="outline" className="text-xs">Website</Badge>}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            <p className="text-xs text-muted-foreground mt-3">Profit is sales less selling fees and your cost price, before postage. Add missing cost prices on the Cost prices page.</p>
          </>
        )}
      </main>
    </div>
  );
};

export default TopSellersPage;
