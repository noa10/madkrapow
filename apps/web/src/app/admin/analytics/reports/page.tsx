"use client";

/* eslint-disable react-hooks/set-state-in-effect */
import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Download, FileSpreadsheet, Calendar, Filter, DollarSign, ShoppingCart, TrendingUp, Truck, Tag } from "lucide-react";
import {
  malaysiaReportDate,
  malaysiaReportDateTime,
  paymentReportLabel,
  reportPaymentLabels,
  type DatePreset,
} from "@/lib/reports/sales-report";

interface Order {
  id: string;
  order_number: string;
  status: string;
  report_amount_cents: number;
  subtotal_cents: number;
  delivery_fee_cents: number;
  discount_cents: number;
  report_paid_at: string;
  report_payment_method: string;
  report_date_estimated: boolean;
}

interface OrderItem {
  id: string;
  order_id: string;
  menu_item_id: string;
  menu_item_name: string;
  quantity: number;
  line_total_cents: number;
}

interface Category {
  id: string;
  name: string;
}

interface MenuItem {
  id: string;
  category_id: string;
  name: string;
}

interface ReportData {
  orders: Order[];
  orderItems: OrderItem[];
  categories: Category[];
  menuItems: MenuItem[];
}


function convertCentsToRM(cents: number): string {
  return (cents / 100).toFixed(2);
}

export default function SalesReportsPage() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [reportData, setReportData] = useState<ReportData | null>(null);
  const [datePreset, setDatePreset] = useState<DatePreset>("last7days");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [paymentMethodFilter, setPaymentMethodFilter] = useState<string>("all");

  const activeRequest = useRef<AbortController | null>(null);
  const fetchReportData = useCallback(async () => {
    activeRequest.current?.abort();
    const request = new AbortController();
    activeRequest.current = request;
    setLoading(true);
    setLoadError(false);

    const params = new URLSearchParams({ preset: datePreset });
    if (datePreset === "custom" && customStart) params.set("start", customStart);
    if (datePreset === "custom" && customEnd) params.set("end", customEnd);

    try {
      const res = await fetch(`/api/admin/sales-reports?${params}`, { signal: request.signal });
      if (!res.ok) throw new Error(`Sales report returned ${res.status}`);
      const data = await res.json();
      if (!request.signal.aborted) {
        setReportData({
          orders: data.orders ?? [],
          orderItems: data.orderItems ?? [],
          categories: data.categories ?? [],
          menuItems: data.menuItems ?? [],
        });
      }
    } catch (err) {
      if (!request.signal.aborted) {
        console.error("[Sales Reports] Fetch failed:", err);
        setReportData(null);
        setLoadError(true);
      }
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [datePreset, customStart, customEnd]);

  useEffect(() => {
    fetchReportData();
    return () => { activeRequest.current?.abort(); };
  }, [fetchReportData]);

  const filteredData = useMemo(() => {
    if (!reportData) return null;

    let orders = [...reportData.orders];

    if (paymentMethodFilter !== "all") {
      orders = orders.filter(o => o.report_payment_method === paymentMethodFilter);
    }

    const orderIds = new Set(orders.map(o => o.id));
    let orderItems = reportData.orderItems.filter(oi => orderIds.has(oi.order_id));

    if (categoryFilter !== "all") {
      const menuItemIds = new Set(
        reportData.menuItems
          .filter(mi => mi.category_id === categoryFilter)
          .map(mi => mi.id)
      );
      const filteredOrderItemIds = new Set(
        orderItems
          .filter(oi => menuItemIds.has(oi.menu_item_id))
          .map(oi => oi.id)
      );
      const matchingOrders = new Set(orderItems
        .filter(oi => filteredOrderItemIds.has(oi.id)).map(oi => oi.order_id));
      orders = orders.filter(o => matchingOrders.has(o.id));
      orderItems = orderItems.filter(oi => matchingOrders.has(oi.order_id));
    }

    return { orders, orderItems };
  }, [reportData, categoryFilter, paymentMethodFilter]);

  const stats = useMemo(() => {
    if (!filteredData) return null;
    
    const { orders, orderItems } = filteredData;
    
    const totalRevenue = orders.reduce((sum, o) => sum + o.report_amount_cents, 0);
    const totalOrders = orders.length;
    const avgOrderValue = totalOrders > 0 ? totalRevenue / totalOrders : 0;
    const totalDeliveryFees = orders.reduce((sum, o) => sum + o.delivery_fee_cents, 0);
    const totalDiscounts = orders.reduce((sum, o) => sum + o.discount_cents, 0);

    const categoryRevenue: Record<string, number> = {};
    const menuItemIdToCategory: Record<string, string> = {};
    reportData?.menuItems.forEach(mi => {
      menuItemIdToCategory[mi.id] = mi.category_id;
    });
    
    orderItems.forEach(oi => {
      const categoryId = menuItemIdToCategory[oi.menu_item_id];
      if (categoryId) {
        categoryRevenue[categoryId] = (categoryRevenue[categoryId] || 0) + oi.line_total_cents;
      }
    });

    const categoryBreakdown = reportData?.categories.map(cat => ({
      name: cat.name,
      revenue: categoryRevenue[cat.id] || 0,
      percentage: totalRevenue > 0 ? ((categoryRevenue[cat.id] || 0) / totalRevenue) * 100 : 0,
    })) || [];

    const payments = new Map<string, { count: number; revenue: number }>();
    for (const order of orders) {
      const label = paymentReportLabel(order.report_payment_method);
      const entry = payments.get(label) ?? { count: 0, revenue: 0 };
      payments.set(label, {
        count: entry.count + 1,
        revenue: entry.revenue + order.report_amount_cents,
      });
    }

    return {
      totalRevenue,
      totalOrders,
      avgOrderValue,
      totalDeliveryFees,
      totalDiscounts,
      categoryBreakdown: categoryBreakdown.sort((a, b) => b.revenue - a.revenue),
      paymentMethodBreakdown: [...payments].map(([method, value]) => ({ method, ...value })),
    };
  }, [filteredData, reportData]);

  const exportToCSV = () => {
    if (!filteredData || !stats) return;

    const { orders } = filteredData;
    
    const headers = [
      "Order Number",
      "Sale Time (MYT)",
      "Estimated Time",
      "Status",
      "Subtotal (RM)",
      "Delivery Fee (RM)",
      "Discount (RM)",
      "Total (RM)",
      "Payment Method",
    ];

    const rows = orders.map(order => [
      order.order_number,
      malaysiaReportDateTime(order.report_paid_at),
      order.report_date_estimated ? "Yes" : "No",
      order.status,
      convertCentsToRM(order.subtotal_cents),
      convertCentsToRM(order.delivery_fee_cents),
      convertCentsToRM(order.discount_cents),
      convertCentsToRM(order.report_amount_cents),
      paymentReportLabel(order.report_payment_method),
    ]);

    const csvContent = [
      headers.join(","),
      ...rows.map(row => row.map(cell => `"${cell}"`).join(","))
    ].join("\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.setAttribute("href", url);
    link.setAttribute("download", `sales-report-${malaysiaReportDate(new Date())}.csv`);
    link.style.visibility = "hidden";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold font-display">Sales Reports</h1>
        <Button onClick={exportToCSV} disabled={!filteredData || loading}>
          <Download className="h-4 w-4 mr-2" />
          Export CSV
        </Button>
      </div>

      <Card className="bg-card border-border shadow-sm rounded-xl">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 font-display">
            <Filter className="h-5 w-5" />
            Filters
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label className="text-sm font-medium mb-1 block">Date Range</label>
              <Select value={datePreset} onValueChange={(v: string) => setDatePreset(v as DatePreset)}>
                <SelectTrigger placeholder="Select date range">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="today">Today</SelectItem>
                  <SelectItem value="yesterday">Yesterday</SelectItem>
                  <SelectItem value="last7days">Last 7 Days</SelectItem>
                  <SelectItem value="last30days">Last 30 Days</SelectItem>
                  <SelectItem value="thisWeek">This Week</SelectItem>
                  <SelectItem value="thisMonth">This Month</SelectItem>
                  <SelectItem value="custom">Custom Range</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {datePreset === "custom" && (
              <>
                <div>
                  <label className="text-sm font-medium mb-1 block">Start Date</label>
                  <Input
                    type="date"
                    value={customStart}
                    onChange={(e) => setCustomStart(e.target.value)}
                  />
                </div>
                <div>
                  <label className="text-sm font-medium mb-1 block">End Date</label>
                  <Input
                    type="date"
                    value={customEnd}
                    onChange={(e) => setCustomEnd(e.target.value)}
                  />
                </div>
              </>
            )}

            <div>
              <label className="text-sm font-medium mb-1 block">Category</label>
              <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                <SelectTrigger placeholder="All Categories">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Categories</SelectItem>
                  {reportData?.categories.map((cat) => (
                    <SelectItem key={cat.id} value={cat.id}>
                      {cat.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <label className="text-sm font-medium mb-1 block">Payment Method</label>
              <Select value={paymentMethodFilter} onValueChange={setPaymentMethodFilter}>
                <SelectTrigger placeholder="All Methods">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Methods</SelectItem>
                  {Object.entries(reportPaymentLabels).map(([method, label]) => (
                    <SelectItem key={method} value={method}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex gap-2">
            <Button variant="outline" onClick={fetchReportData} disabled={loading}>
              <Calendar className="h-4 w-4 mr-2" />
              Refresh Report
            </Button>
          </div>
        </CardContent>
      </Card>

      {loading ? (
        <div className="flex items-center justify-center py-12">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
        </div>
      ) : loadError ? (
        <p role="alert" className="text-destructive">Sales report couldn’t load. Refresh to try again.</p>
      ) : stats && (
        <>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-5">
            <Card className="bg-card border-border shadow-sm rounded-xl">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">Total Revenue</CardTitle>
                <div className="rounded-lg p-1.5 bg-primary/10">
                  <DollarSign className="h-4 w-4 text-primary" />
                </div>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold font-display text-foreground">RM {convertCentsToRM(stats.totalRevenue)}</div>
              </CardContent>
            </Card>
            <Card className="bg-card border-border shadow-sm rounded-xl">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">Total Orders</CardTitle>
                <div className="rounded-lg p-1.5 bg-sky-50 dark:bg-sky-400/10">
                  <ShoppingCart className="h-4 w-4 text-sky-800 dark:text-sky-400" />
                </div>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold font-display text-foreground">{stats.totalOrders}</div>
              </CardContent>
            </Card>
            <Card className="bg-card border-border shadow-sm rounded-xl">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">Avg Order Value</CardTitle>
                <div className="rounded-lg p-1.5 bg-feedback-success-soft dark:bg-emerald-400/10">
                  <TrendingUp className="h-4 w-4 text-feedback-success dark:text-emerald-400" />
                </div>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold font-display text-foreground">RM {convertCentsToRM(stats.avgOrderValue)}</div>
              </CardContent>
            </Card>
            <Card className="bg-card border-border shadow-sm rounded-xl">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">Delivery Fees</CardTitle>
                <div className="rounded-lg p-1.5 bg-violet-50 dark:bg-violet-400/10">
                  <Truck className="h-4 w-4 text-violet-800 dark:text-violet-400" />
                </div>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold font-display text-foreground">RM {convertCentsToRM(stats.totalDeliveryFees)}</div>
              </CardContent>
            </Card>
            <Card className="bg-card border-border shadow-sm rounded-xl">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">Discounts</CardTitle>
                <div className="rounded-lg p-1.5 bg-rose-50 dark:bg-rose-400/10">
                  <Tag className="h-4 w-4 text-rose-800 dark:text-rose-400" />
                </div>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold font-display text-foreground">RM {convertCentsToRM(stats.totalDiscounts)}</div>
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <Card className="bg-card border-border shadow-sm rounded-xl">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 font-display">
                  <FileSpreadsheet className="h-5 w-5 text-primary" />
                  Revenue by Category
                </CardTitle>
              </CardHeader>
              <CardContent>
                {stats.categoryBreakdown.length > 0 ? (
                  <Table>
                    <TableHeader>
                      <TableRow className="border-border hover:bg-transparent">
                        <TableHead className="text-muted-foreground">Category</TableHead>
                        <TableHead className="text-right text-muted-foreground">Revenue</TableHead>
                        <TableHead className="text-right text-muted-foreground">%</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {stats.categoryBreakdown.map((cat) => (
                        <TableRow key={cat.name} className="border-border hover:bg-secondary/50">
                          <TableCell className="font-medium">{cat.name}</TableCell>
                          <TableCell className="text-right">RM {convertCentsToRM(cat.revenue)}</TableCell>
                          <TableCell className="text-right text-muted-foreground">{cat.percentage.toFixed(1)}%</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <p className="text-muted-foreground text-sm italic">No data available</p>
                )}
              </CardContent>
            </Card>

            <Card className="bg-card border-border shadow-sm rounded-xl">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 font-display">
                  <FileSpreadsheet className="h-5 w-5 text-primary" />
                  Payment Method Breakdown
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow className="border-border hover:bg-transparent">
                      <TableHead className="text-muted-foreground">Method</TableHead>
                      <TableHead className="text-right text-muted-foreground">Orders</TableHead>
                      <TableHead className="text-right text-muted-foreground">Revenue</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {stats.paymentMethodBreakdown.map((pm) => (
                      <TableRow key={pm.method} className="border-border hover:bg-secondary/50">
                        <TableCell className="font-medium">{pm.method}</TableCell>
                        <TableCell className="text-right">{pm.count}</TableCell>
                        <TableCell className="text-right">RM {convertCentsToRM(pm.revenue)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </div>

          <Card className="bg-card border-border shadow-sm rounded-xl">
            <CardHeader>
              <CardTitle className="font-display">Order Details</CardTitle>
            </CardHeader>
            <CardContent>
              {filteredData?.orders.length && filteredData.orders.length > 0 ? (
                <Table>
                  <TableHeader>
                    <TableRow className="border-border hover:bg-transparent">
                      <TableHead className="text-muted-foreground">Order #</TableHead>
                      <TableHead className="text-muted-foreground">Sale Time (MYT)</TableHead>
                      <TableHead className="text-muted-foreground">Status</TableHead>
                      <TableHead className="text-right text-muted-foreground">Subtotal</TableHead>
                      <TableHead className="text-right text-muted-foreground">Delivery</TableHead>
                      <TableHead className="text-right text-muted-foreground">Discount</TableHead>
                      <TableHead className="text-right text-muted-foreground">Total</TableHead>
                      <TableHead className="text-muted-foreground">Payment</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredData.orders.slice(0, 100).map((order) => (
                      <TableRow key={order.id} className="border-border hover:bg-secondary/50">
                        <TableCell className="font-medium">{order.order_number}</TableCell>
                        <TableCell className="text-muted-foreground whitespace-nowrap">{malaysiaReportDateTime(order.report_paid_at)}{order.report_date_estimated ? " (est.)" : ""}</TableCell>
                        <TableCell>
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${
                            order.status === "delivered" ? "bg-feedback-success-soft dark:bg-emerald-500/10 text-feedback-success dark:text-emerald-500 border-feedback-success-border dark:border-emerald-500/20" :
                            order.status === "picked_up" ? "bg-sky-50 dark:bg-sky-500/10 text-sky-800 dark:text-sky-500 border-sky-900/20 dark:border-sky-500/20" :
                            order.status === "paid" ? "bg-sky-50 dark:bg-sky-500/10 text-sky-800 dark:text-sky-500 border-sky-900/20 dark:border-sky-500/20" :
                            "bg-feedback-warning-soft dark:bg-amber-500/10 text-feedback-warning dark:text-amber-500 border-feedback-warning-border dark:border-amber-500/20"
                          }`}>
                            {order.status}
                          </span>
                        </TableCell>
                        <TableCell className="text-right">RM {convertCentsToRM(order.subtotal_cents)}</TableCell>
                        <TableCell className="text-right text-muted-foreground">RM {convertCentsToRM(order.delivery_fee_cents)}</TableCell>
                        <TableCell className="text-right text-destructive">-RM {convertCentsToRM(order.discount_cents)}</TableCell>
                        <TableCell className="text-right font-bold text-foreground">RM {convertCentsToRM(order.report_amount_cents)}</TableCell>
                        <TableCell className="text-muted-foreground">{paymentReportLabel(order.report_payment_method)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <p className="text-muted-foreground text-sm italic">No orders found for the selected filters</p>
              )}
              {filteredData && filteredData.orders.length > 100 && (
                <p className="text-sm text-muted-foreground mt-4 italic">
                  Showing first 100 of {filteredData.orders.length} orders. Export to CSV for complete data.
                </p>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
