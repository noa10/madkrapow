import { createRoot } from 'react-dom/client'
import AdminLayout from '../../apps/web/src/app/admin/layout'
import KitchenDisplay from '../../apps/web/src/app/admin/kitchen/page'
import POS from '../../apps/web/src/app/pos/page'
import { AppearanceProvider } from '../../apps/web/src/components/appearance/AppearanceProvider'

const kitchen = window.location.pathname === '/admin/kitchen'
createRoot(document.getElementById('root')!).render(
  <AppearanceProvider>
    {kitchen ? <AdminLayout><KitchenDisplay /></AdminLayout> : <POS />}
  </AppearanceProvider>,
)
