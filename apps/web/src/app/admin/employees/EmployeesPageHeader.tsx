import Link from "next/link"
import { Plus, Users } from "lucide-react"
import { Button } from "@/components/ui/button"

export function EmployeesPageHeader() {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="flex items-center gap-2 text-xl font-bold font-display sm:text-2xl">
        <Users className="h-5 w-5 sm:h-6 sm:w-6" />
        Employees
      </h1>
      <Button asChild className="gap-1 px-3 shadow-gold sm:gap-2 sm:px-4">
        <Link href="/admin/employees/new" aria-label="Add Employee">
          <Plus className="h-4 w-4" />
          <span className="sm:hidden">Add</span>
          <span className="hidden sm:inline">Add Employee</span>
        </Link>
      </Button>
    </div>
  )
}
