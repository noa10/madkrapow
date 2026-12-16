import type { PromoCode } from "@/hooks/use-promos";

export function getPromoStatus(promo: PromoCode): { label: string; color: string; textColor?: string } {
  const now = new Date();
  if (!promo.is_active) return { label: "Inactive", color: "bg-muted dark:bg-gray-500/20 border-border dark:border-gray-500/30", textColor: "text-muted-foreground dark:text-gray-400" };
  if (promo.max_uses !== null && promo.current_uses >= promo.max_uses)
    return { label: "Depleted", color: "bg-orange-50 dark:bg-orange-500/20 border-orange-900/20 dark:border-orange-500/30", textColor: "text-orange-800 dark:text-orange-400" };
  if (promo.valid_until && new Date(promo.valid_until) < now)
    return { label: "Expired", color: "bg-feedback-danger-soft dark:bg-red-500/20 border-feedback-danger-border dark:border-red-500/30", textColor: "text-feedback-danger dark:text-red-400" };
  if (promo.valid_from && new Date(promo.valid_from) > now)
    return { label: "Scheduled", color: "bg-blue-50 dark:bg-blue-500/20 border-blue-900/20 dark:border-blue-500/30", textColor: "text-blue-800 dark:text-blue-400" };
  return { label: "Active", color: "bg-feedback-success-soft dark:bg-green-500/20 border-feedback-success-border dark:border-green-500/30", textColor: "text-feedback-success dark:text-green-400" };
}

export function getPromoStatusTable(promo: PromoCode): { label: string; color: string } {
  const now = new Date();
  if (!promo.is_active) return { label: "Inactive", color: "bg-muted text-foreground dark:bg-gray-500 dark:text-white" };
  if (promo.max_uses !== null && promo.current_uses >= promo.max_uses)
    return { label: "Depleted", color: "bg-orange-50 text-orange-900 dark:bg-orange-500 dark:text-white" };
  if (promo.valid_until && new Date(promo.valid_until) < now)
    return { label: "Expired", color: "bg-feedback-danger-soft text-feedback-danger dark:bg-red-500 dark:text-white" };
  if (promo.valid_from && new Date(promo.valid_from) > now)
    return { label: "Scheduled", color: "bg-blue-50 text-blue-900 dark:bg-blue-500 dark:text-white" };
  return { label: "Active", color: "bg-feedback-success-soft text-feedback-success dark:bg-green-500 dark:text-white" };
}

export function formatDiscount(promo: PromoCode): string {
  if (promo.discount_type === "percentage") return `${promo.discount_value}%`;
  return `RM ${(promo.discount_value / 100).toFixed(2)}`;
}

export function formatCurrency(cents: number | null): string {
  if (cents === null || cents === undefined) return "—";
  return `RM ${(cents / 100).toFixed(2)}`;
}

export function formatDate(dateStr: string | null): string {
  if (!dateStr) return "—";
  return new Date(dateStr).toLocaleDateString("en-MY", { year: "numeric", month: "short", day: "numeric" });
}
