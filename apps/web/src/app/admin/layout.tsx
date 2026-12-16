"use client";

import { useState, useEffect } from "react";
import { usePathname } from "next/navigation";
import { NewOrderAlert } from "@/components/admin/NewOrderAlert";
import { Menu } from "lucide-react";
import { allNavItems } from "@/lib/admin/nav-items";
import { getBrowserClient } from "@/lib/supabase/client";
import { type StaffRole } from "@/lib/auth/roles";
import {
  getAdminAuth,
  getCachedAdminAuth,
  subscribeAdminAuth,
  type AdminAuthSnapshot,
} from "@/lib/admin/role-cache";
import { AdminSidebar } from "@/components/layout/AdminSidebar";
import { AdminBottomNav } from "@/components/layout/AdminBottomNav";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [auth, setAuth] = useState<AdminAuthSnapshot | null>(() => getCachedAdminAuth());
  const [isChecking, setIsChecking] = useState(() => getCachedAdminAuth() === null);
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const supabase = getBrowserClient();

  const staffRoles: StaffRole[] = ["admin", "manager", "cashier", "kitchen"];
  const hasAccess = auth !== null && staffRoles.includes(auth.role as StaffRole);
  const userRole = auth?.role ?? null;
  const isLoading = isChecking;

  useEffect(() => {
    const stored = localStorage.getItem("sidebar:admin");
    if (stored !== null) {
      setCollapsed(stored === "true");
    }
  }, []);

  useEffect(() => {
    localStorage.setItem("sidebar:admin", String(collapsed));
  }, [collapsed]);

  useEffect(() => {
    let cancelled = false;

    // `getAdminAuth()` resolves synchronously from the shared cache when it is
    // warm, so this is safe to call unconditionally. Returning early based on
    // `getCachedAdminAuth()` could leave `isChecking` true if another caller
    // populated the cache between the initial render and this effect.
    getAdminAuth()
      .then((snapshot) => {
        if (!cancelled) setAuth(snapshot);
      })
      .catch((error) => {
        console.error("Role check failed:", error);
        if (!cancelled) setAuth({ user: null, role: null });
      })
      .finally(() => {
        if (!cancelled) setIsChecking(false);
      });

    // Keep the shell in sync with sign-out/sign-in and role updates instead of
    // serving a stale cached role until the next hard navigation.
    const unsubscribe = subscribeAdminAuth((snapshot) => {
      if (!cancelled) setAuth(snapshot);
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [supabase]);

  useEffect(() => {
    if (!isLoading && !hasAccess) {
      window.location.href = "/";
    }
  }, [isLoading, hasAccess]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }

  if (!hasAccess) {
    return null;
  }

  const navItems = allNavItems.filter((item) =>
    item.roles.includes(userRole as StaffRole)
  );

  return (
    <div className="min-h-screen bg-background">
      {/* Mobile header */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-border bg-card/95 backdrop-blur-xl dark:border-white/8 dark:bg-black/60 px-4 py-3 lg:contents">
        <div className="flex min-w-0 items-center gap-3 lg:hidden">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            aria-label="Toggle navigation menu"
          >
            <Menu className="h-5 w-5 text-foreground" />
          </Button>
          <span className="truncate text-sm font-semibold font-heading text-foreground">
            Mad Krapow Admin
          </span>
        </div>
        {navItems.some(item => item.key === "orders" && item.href === pathname) && <NewOrderAlert />}
      </header>

      {/* Sidebar */}
      <AdminSidebar
        mobileOpen={mobileMenuOpen}
        onMobileClose={() => setMobileMenuOpen(false)}
        navItems={navItems}
        collapsed={collapsed}
        onToggleCollapsed={() => setCollapsed((prev) => !prev)}
      />

      {/* Main content */}
      <main className={cn("min-h-screen transition-all duration-300 ease-in-out pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-0", collapsed ? "lg:ml-[72px]" : "lg:ml-[260px]")}>
        <div className="p-4 md:p-6 lg:p-8">{children}</div>
      </main>

      <AdminBottomNav navItems={navItems} />
    </div>
  );
}
