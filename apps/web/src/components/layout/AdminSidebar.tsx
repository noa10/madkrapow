"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { Store } from "lucide-react"
import { cn } from "@/lib/utils"
import { groupNavItems } from "@/lib/admin/nav-groups"
import { ResponsiveSidebar } from "@/components/layout/ResponsiveSidebar"
import { SidebarHeader } from "@/components/layout/SidebarHeader"
import { Tooltip } from "@/components/ui/Tooltip"

interface NavItem {
  key: string
  href: string
  label: string
  icon: React.ElementType
}

interface AdminSidebarProps {
  mobileOpen: boolean
  onMobileClose: () => void
  navItems: NavItem[]
  collapsed?: boolean
  onToggleCollapsed?: () => void
}

export function AdminSidebar({ mobileOpen, onMobileClose, navItems, collapsed = false, onToggleCollapsed }: AdminSidebarProps) {
  const pathname = usePathname()

  const desktopWidth = collapsed ? "w-[72px]" : "w-[260px]"

  const activeItem = navItems
    .filter(
      (item) =>
        pathname === item.href ||
        (item.href !== "/admin" && pathname.startsWith(item.href + "/"))
    )
    .sort((a, b) => b.href.length - a.href.length)[0]

  return (
    <ResponsiveSidebar mobileOpen={mobileOpen} onMobileClose={onMobileClose} desktopWidth={desktopWidth}>
      <div className="flex h-full flex-col">
        <div className="shrink-0">
          <SidebarHeader
            collapsed={collapsed}
            onToggleCollapsed={onToggleCollapsed ?? (() => {})}
            logoHref="/admin"
            logoTooltip="Dashboard"
          />
        </div>

        {/* Navigation */}
        <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-3">
          {groupNavItems(navItems).map((group, index) => (
            <div key={group.key} role="group" aria-label={group.label} className="space-y-1">
              {index > 0 && collapsed && (
                <div className="hidden lg:block border-t border-white/8 pt-2" />
              )}
              <p
                className={cn(
                  "px-4 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground",
                  collapsed && "lg:hidden"
                )}
              >
                {group.label}
              </p>
              {group.items.map((item) => {
                const isActive = activeItem?.key === item.key
                const link = (
                  <Link
                    key={item.key}
                    href={item.href}
                    onClick={() => onMobileClose()}
                    aria-label={item.label}
                    className={cn(
                      collapsed
                        ? "flex justify-center p-3 rounded-lg transition-all duration-200"
                        : "flex items-center gap-3 px-4 py-2.5 rounded-lg text-sm transition-all duration-200",
                      isActive
                        ? "bg-gold/15 text-gold font-medium"
                        : "text-muted-foreground hover:bg-white/5 hover:text-foreground"
                    )}
                  >
                    <item.icon className="h-5 w-5 shrink-0" />
                    <span className={cn("transition-opacity", collapsed && "lg:hidden")}>
                      {item.label}
                    </span>
                  </Link>
                )
                return collapsed ? (
                  <Tooltip key={item.key} content={item.label}>
                    {link}
                  </Tooltip>
                ) : (
                  link
                )
              })}
            </div>
          ))}
        </nav>

        {/* Bottom section — pinned; the nav above it scrolls instead */}
        <div className="shrink-0 border-t border-white/8 p-4">
          {collapsed ? (
            <Tooltip content="Back to Store">
              <Link
                href="/"
                onClick={() => onMobileClose()}
                aria-label="Back to Store"
                className="flex justify-center p-3 rounded-lg text-xs text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground"
              >
                <Store className="h-5 w-5 shrink-0" />
              </Link>
            </Tooltip>
          ) : (
            <Link
              href="/"
              onClick={() => onMobileClose()}
              className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground"
            >
              <Store className="h-3.5 w-3.5 shrink-0" />
              <span>Back to Store</span>
            </Link>
          )}
        </div>
      </div>
    </ResponsiveSidebar>
  )
}
