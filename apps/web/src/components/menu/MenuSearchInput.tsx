"use client";

import { Search, X } from "lucide-react";
import { cn } from "@/lib/utils";

interface MenuSearchInputProps {
  value: string;
  onChange: (value: string) => void;
  className?: string;
  /** `compact` is used inside the sticky mobile bar to save vertical space. */
  size?: "default" | "compact";
}

export function MenuSearchInput({
  value,
  onChange,
  className,
  size = "default",
}: MenuSearchInputProps) {
  const compact = size === "compact";

  return (
    <div className={className}>
      <div className="relative">
        <Search
          className={cn(
            "pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground",
            compact ? "h-3.5 w-3.5" : "h-4 w-4"
          )}
          aria-hidden
        />
        <input
          type="text"
          inputMode="search"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="Search the menu"
          aria-label="Search the menu"
          autoComplete="off"
          spellCheck={false}
          className={cn(
            "w-full rounded-full border border-border bg-surface text-foreground transition-colors placeholder:text-muted-foreground focus:border-border-2 focus:outline-none focus:ring-2 focus:ring-primary/30",
            compact ? "h-10 pl-9 pr-9 text-[13px]" : "h-11 pl-10 pr-10 text-sm"
          )}
        />
        {value.length > 0 && (
          <button
            type="button"
            onClick={() => onChange("")}
            aria-label="Clear search"
            className={cn(
              "absolute top-1/2 grid -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-surface-3 hover:text-foreground",
              compact ? "right-1.5 h-6 w-6" : "right-2 h-7 w-7"
            )}
          >
            <X className={compact ? "h-3.5 w-3.5" : "h-4 w-4"} aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}
