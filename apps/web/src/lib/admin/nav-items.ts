import {
  LayoutDashboard,
  ClipboardList,
  ChefHat,
  UtensilsCrossed,
  Users,
  BarChart3,
  FileBarChart2,
  BadgePercent,
  Settings,
  Store,
  Armchair,
  Printer,
} from "lucide-react";
import type { StaffRole } from "@/lib/auth/roles";

export interface NavItem {
  key: string;
  href: string;
  label: string;
  icon: React.ElementType;
  roles: StaffRole[];
}

export const allNavItems: NavItem[] = [
  { key: "dashboard", label: "Dashboard", href: "/admin", icon: LayoutDashboard, roles: ["admin", "manager", "cashier", "kitchen"] },
  { key: "orders", label: "Orders", href: "/admin/orders", icon: ClipboardList, roles: ["admin", "manager", "cashier"] },
  { key: "pos", label: "POS", href: "/pos", icon: Store, roles: ["admin", "manager", "cashier"] },
  { key: "tables", label: "Tables", href: "/admin/tables", icon: Armchair, roles: ["admin", "manager"] },
  { key: "kitchen", label: "Kitchen", href: "/admin/kitchen", icon: ChefHat, roles: ["admin", "manager", "kitchen"] },
  { key: "printing", label: "Printing", href: "/admin/printing", icon: Printer, roles: ["admin", "manager"] },
  { key: "menu", label: "Menu", href: "/admin/menu", icon: UtensilsCrossed, roles: ["admin", "manager"] },
  { key: "employees", label: "Employees", href: "/admin/employees", icon: Users, roles: ["admin", "manager"] },
  { key: "analytics", label: "Analytics", href: "/admin/analytics", icon: BarChart3, roles: ["admin"] },
  { key: "reports", label: "Reports", href: "/admin/analytics/reports", icon: FileBarChart2, roles: ["admin", "manager"] },
  { key: "promos", label: "Promos", href: "/admin/promos", icon: BadgePercent, roles: ["admin", "manager"] },
  { key: "settings", label: "Settings", href: "/admin/settings", icon: Settings, roles: ["admin"] },
];
