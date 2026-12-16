"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { Ellipsis, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { AppearanceToggle } from "@/components/appearance/AppearanceToggle";
import { AppearanceSettingsDialog } from "@/components/appearance/AppearanceSettingsDialog";
import { cn } from "@/lib/utils";
import { findActiveNavItem } from "@/lib/admin/nav-active";
import type { NavItem } from "@/lib/admin/nav-items";

interface AdminBottomNavProps {
  navItems: NavItem[];
}

const primaryKeys = ["orders", "pos", "tables", "kitchen"];
const groups = [
  { title: "Overview", keys: ["dashboard", "analytics", "reports"] },
  { title: "Management", keys: ["menu", "employees", "promos"] },
  { title: "Configuration", keys: ["printing", "settings"] },
];

function tabClass(active: boolean) {
  return cn(
    "flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg py-2 text-[11px] font-medium leading-tight",
    active ? "text-primary" : "text-muted-foreground hover:text-foreground",
  );
}

export function AdminBottomNav({ navItems }: AdminBottomNavProps) {
  const pathname = usePathname();
  const activeItem = findActiveNavItem(pathname, navItems);
  const dialog = useRef<HTMLDialogElement>(null);
  const byKey = new Map(navItems.map((item) => [item.key, item]));
  const visible = (keys: string[]) =>
    keys.flatMap((key) => byKey.get(key) ?? []);
  const moreActive = !!activeItem && !primaryKeys.includes(activeItem.key);

  useEffect(() => {
    const sheet = dialog.current;
    const desktop = window.matchMedia("(min-width: 64rem)");
    const close = () => sheet?.close();
    close();
    desktop.addEventListener("change", close);
    return () => desktop.removeEventListener("change", close);
  }, [pathname]);

  return (
    <>
      <nav
        className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 backdrop-blur-xl lg:hidden dark:border-white/8 dark:bg-black/90"
        style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
        aria-label="Mobile navigation"
      >
        <div className="flex px-1 py-1">
          {visible(primaryKeys).map((item) => {
            const isActive = activeItem?.key === item.key;
            return (
              <Link
                key={item.key}
                href={item.href}
                className={tabClass(isActive)}
                aria-current={isActive ? "page" : undefined}
              >
                <item.icon
                  className="h-5 w-5"
                  strokeWidth={isActive ? 2.5 : 2}
                />
                <span>{item.label}</span>
              </Link>
            );
          })}
          <button
            type="button"
            className={tabClass(moreActive)}
            aria-haspopup="dialog"
            data-active={moreActive}
            aria-current={moreActive ? "location" : undefined}
            onClick={() => dialog.current?.showModal()}
          >
            <Ellipsis className="size-5" />
            More
          </button>
        </div>
      </nav>
      <dialog
        ref={dialog}
        aria-labelledby="admin-more-title"
        className="fixed inset-x-0 top-auto bottom-0 mx-auto mb-0 max-h-[85dvh] w-full max-w-lg scroll-pt-[3.75rem] overflow-y-auto overscroll-contain rounded-t-3xl bg-card p-0 text-foreground shadow-2xl backdrop:bg-black/65"
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div className="px-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          <div className="sticky top-0 flex items-center justify-between bg-card py-2">
            <h2 id="admin-more-title" className="text-xl font-bold">
              More
            </h2>
            <button
              type="button"
              aria-label="Close"
              className="grid size-11 place-items-center rounded-full bg-muted"
              onClick={() => dialog.current?.close()}
            >
              <X className="size-5" />
            </button>
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-3">
            <AppearanceSettingsDialog />
            <AppearanceToggle />
          </div>
          {groups.map(({ title, keys }) => {
            const items = visible(keys);
            if (!items.length) return null;
            return (
              <section key={title} className="border-t border-border py-2">
                <h3 className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {title}
                </h3>
                {items.map((item) => (
                  <Link
                    key={item.key}
                    href={item.href}
                    aria-current={activeItem === item ? "page" : undefined}
                    onClick={() => dialog.current?.close()}
                    className="flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm font-medium hover:bg-muted aria-[current=page]:bg-primary/10 aria-[current=page]:text-primary"
                  >
                    <item.icon className="size-5" />
                    {item.key === "promos" ? "Promotions" : item.label}
                  </Link>
                ))}
              </section>
            );
          })}
        </div>
      </dialog>
    </>
  );
}
