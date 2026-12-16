import * as React from "react";
import { cn } from "@/lib/utils";
import { Check } from "lucide-react";

export interface CheckboxProps
  extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
}

const Checkbox = React.forwardRef<HTMLInputElement, CheckboxProps>(
  ({ className, label, ...props }, ref) => {
    return (
      <label className={cn("flex items-center gap-2", props.disabled ? "cursor-not-allowed" : "cursor-pointer")}>
        <div className="relative flex items-center">
          <input
            type="checkbox"
            className="peer sr-only"
            ref={ref}
            {...props}
          />
          <div
            aria-hidden
            className={cn(
              "h-4 w-4 rounded border border-primary bg-background transition-colors",
              "peer-focus-visible:outline-none peer-focus-visible:ring-1 peer-focus-visible:ring-ring",
              "peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
              "peer-checked:bg-primary peer-checked:border-primary",
              "light:peer-aria-invalid:border-feedback-danger",
              className
            )}
          />
          <Check aria-hidden className="pointer-events-none absolute top-1/2 left-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 text-primary-foreground opacity-0 transition-opacity peer-checked:opacity-100" />
        </div>
        {label && (
          <span className="text-sm font-medium leading-none text-foreground">
            {label}
          </span>
        )}
      </label>
    );
  }
);
Checkbox.displayName = "Checkbox";

export { Checkbox };
