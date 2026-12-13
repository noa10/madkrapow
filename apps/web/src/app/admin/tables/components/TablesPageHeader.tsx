import { Plus, Printer } from "lucide-react"
import { Button } from "@/components/ui/button"

interface TablesPageHeaderProps {
  printDisabled: boolean
  onPrint: () => void
  onAdd: () => void
}

/**
 * Tables heading and floor-plan actions. Below `sm` the actions stack into
 * full-width buttons so the pair cannot overflow a 320px viewport; from `sm`
 * up they sit in a row beside the heading, as before.
 */
export function TablesPageHeader({
  printDisabled,
  onPrint,
  onAdd,
}: TablesPageHeaderProps) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-bold text-foreground md:text-3xl">
          Tables
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Manage the floor plan and print a QR code for every table.
        </p>
      </div>
      <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
        <Button
          variant="outline"
          onClick={onPrint}
          disabled={printDisabled}
          className="w-full sm:w-auto"
        >
          <Printer className="h-4 w-4" />
          Print QR sheet
        </Button>
        <Button onClick={onAdd} className="w-full sm:w-auto">
          <Plus className="h-4 w-4" />
          Add table
        </Button>
      </div>
    </header>
  )
}
