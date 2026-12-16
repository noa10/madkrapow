"use client"

import Link from "next/link"
import Image from "next/image"
import { usePathname } from "next/navigation"
import {
  Home,
  UtensilsCrossed,
  Info,
  ShoppingBag,
  Store,
  LogOut,
  User,
} from "lucide-react"
import { getBrowserClient } from "@/lib/supabase/client"
import { isAdminUser } from "@/lib/auth/roles"
import { useClientUser } from "@/lib/auth/client-user"
import { useCartStore } from "@/stores/cart"
import { cn } from "@/lib/utils"
import { ResponsiveSidebar } from "@/components/layout/ResponsiveSidebar"
import { SidebarHeader } from "@/components/layout/SidebarHeader"

interface NavItem {
  href: string
  label: string
  icon: React.ElementType
}

const navItems: NavItem[] = [
  { href: "/", label: "Home", icon: Home },
  { href: "/menu", label: "Menu", icon: UtensilsCrossed },
  { href: "/about", label: "About", icon: Info },
  { href: "/order", label: "Order", icon: ShoppingBag },
]

interface ClientSidebarProps {
  collapsed: boolean
  mobileOpen: boolean
  onMobileClose: () => void
  onToggleCollapsed: () => void
  activeHref?: string
}

export function ClientSidebar({
  collapsed,
  mobileOpen,
  onMobileClose,
  onToggleCollapsed,
  activeHref,
}: ClientSidebarProps) {
  const items = useCartStore((state) => state.items)
  const totalItems = items.reduce((sum, item) => sum + item.quantity, 0)
  const openDrawer = useCartStore((state) => state.openDrawer)

  const user = useClientUser()
  const supabase = getBrowserClient()
  const isAdmin = isAdminUser(user)
  const pathname = usePathname()

  const isActive = (href: string) => {
    if (activeHref) return activeHref === href
    if (href === "/") return pathname === "/"
    return pathname.startsWith(href.split("#")[0])
  }

  const desktopWidth = collapsed ? "w-[72px]" : "w-[260px]"

  return (
    <ResponsiveSidebar
      mobileOpen={mobileOpen}
      onMobileClose={onMobileClose}
      desktopWidth={desktopWidth}
      mobileWidth="w-[260px]"
    >
      <div className="flex h-full flex-col">
        <SidebarHeader
          collapsed={collapsed}
          onToggleCollapsed={onToggleCollapsed}
          logoHref="/"
          logoTooltip="Home"
        />

        {/* Navigation */}
        <nav className="space-y-1 px-3">
          {navItems.map((item) => {
            const Icon = item.icon
            const active = isActive(item.href)
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onMobileClose}
                className={cn(
                  "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-all duration-200",
                  active
                    ? "bg-surface-3 dark:bg-white/10 text-gold font-medium"
                    : "text-muted-foreground hover:bg-surface-2 dark:hover:bg-white/5 hover:text-foreground"
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className={cn("transition-opacity", collapsed && "lg:hidden")}>
                  {item.label}
                </span>
              </Link>
            )
          })}
        </nav>

        {/* Spacer */}
        <div className="flex-1" />

        {/* Bottom section */}
        <div className="space-y-3 p-4 border-t border-border dark:border-white/8">
          <button
            onClick={openDrawer}
            className={cn(
              "w-full rounded-full border border-[var(--line-strong)] bg-[linear-gradient(135deg,rgba(210,176,123,0.24),rgba(210,176,123,0.08))] px-5 py-2.5 text-xs font-medium uppercase tracking-[0.32em] text-gold transition hover:brightness-110",
              collapsed && "px-2"
            )}
          >
            {collapsed ? (
              <span className="inline-block animate-scale-in">
                {totalItems.toString().padStart(2, "0")}
              </span>
            ) : (
              <>
                Cart ·{" "}
                <span className="inline-block animate-scale-in">
                  {totalItems.toString().padStart(2, "0")}
                </span>
              </>
            )}
          </button>

          {user ? (
            <div className={cn("flex flex-col gap-2", collapsed && "items-center")}>
              {isAdmin && (
                <Link
                  href="/admin"
                  onClick={onMobileClose}
                  className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-surface-2 dark:hover:bg-white/5 hover:text-foreground"
                >
                  <Store className="h-3.5 w-3.5 shrink-0" />
                  <span className={cn(collapsed && "lg:hidden")}>Admin Panel</span>
                </Link>
              )}
              <Link
                href="/profile"
                onClick={onMobileClose}
                className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-surface-2 dark:hover:bg-white/5 hover:text-foreground"
              >
                {user?.user_metadata?.avatar_url ? (
                  <Image
                    src={user.user_metadata.avatar_url as string}
                    alt="Profile"
                    width={14}
                    height={14}
                    className="rounded-full object-cover shrink-0"
                  />
                ) : (
                  <User className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className={cn(collapsed && "lg:hidden")}>
                  {user?.email || "Profile"}
                </span>
              </Link>
              <button
                onClick={async () => {
                  await supabase.auth.signOut()
                  onMobileClose()
                  window.location.href = "/"
                }}
                className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-surface-2 dark:hover:bg-white/5 hover:text-feedback-danger dark:hover:text-red-400 w-full text-left"
              >
                <LogOut className="h-3.5 w-3.5 shrink-0" />
                <span className={cn(collapsed && "lg:hidden")}>Sign Out</span>
              </button>
            </div>
          ) : (
            <Link
              href="/auth"
              onClick={onMobileClose}
              className={cn(
                "flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-surface-2 dark:hover:bg-white/5 hover:text-foreground",
                collapsed && "justify-center"
              )}
            >
              <span className={cn(collapsed && "lg:hidden")}>Login</span>
            </Link>
          )}
        </div>
      </div>
    </ResponsiveSidebar>
  )
}
