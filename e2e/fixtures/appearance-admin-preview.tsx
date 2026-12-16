import { createRoot } from 'react-dom/client'
import type { ReactNode } from 'react'
import { AppearanceProvider } from '../../apps/web/src/components/appearance/AppearanceProvider'
import AdminLayout from '../../apps/web/src/app/admin/layout'
import AdminLoading from '../../apps/web/src/app/admin/loading'
import Dashboard from '../../apps/web/src/app/admin/page'
import Analytics from '../../apps/web/src/app/admin/analytics/page'
import Reports from '../../apps/web/src/app/admin/analytics/reports/page'
import Employees from '../../apps/web/src/app/admin/employees/page'
import EditEmployee from '../../apps/web/src/app/admin/employees/[id]/page'
import NewEmployee from '../../apps/web/src/app/admin/employees/new/page'
import Grabfood from '../../apps/web/src/app/admin/grabfood/page'
import Menu from '../../apps/web/src/app/admin/menu/page'
import EditMenu from '../../apps/web/src/app/admin/menu/items/[id]/page'
import NewMenu from '../../apps/web/src/app/admin/menu/items/new/page'
import Orders from '../../apps/web/src/app/admin/orders/page'
import OrderDetail from '../../apps/web/src/app/admin/orders/[id]/page'
import Printing from '../../apps/web/src/app/admin/printing/page'
import Promos from '../../apps/web/src/app/admin/promos/page'
import Settings from '../../apps/web/src/app/admin/settings/page'
import Tables from '../../apps/web/src/app/admin/tables/page'

async function renderRoute(): Promise<ReactNode> {
  switch (location.pathname) {
    case '/admin': return Dashboard()
    case '/admin/analytics': return <Analytics />
    case '/admin/analytics/reports': return <Reports />
    case '/admin/employees': return <Employees />
    case '/admin/employees/preview-employee': return <EditEmployee />
    case '/admin/employees/new': return <NewEmployee />
    case '/admin/grabfood': return <Grabfood />
    case '/admin/menu': return <Menu />
    case '/admin/menu/items/preview-dish': return <EditMenu />
    case '/admin/menu/items/new': return <NewMenu />
    case '/admin/orders': return <Orders />
    case '/admin/orders/preview-order': return <OrderDetail />
    case '/admin/printing': return <Printing />
    case '/admin/promos': return <Promos />
    case '/admin/settings': return Settings()
    case '/admin/tables': return <Tables />
    case '/admin/fixture-loading': return <AdminLoading />
    default: throw new Error('Unlisted staff appearance fixture route')
  }
}

const container = document.getElementById('root')
if (!container) throw new Error('Missing staff appearance fixture root')
const root = createRoot(container)
void renderRoute().then(content => {
  root.render(<AppearanceProvider><AdminLayout>{content}</AdminLayout></AppearanceProvider>)
})
