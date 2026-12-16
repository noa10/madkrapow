import { createRoot } from 'react-dom/client'
import PosPage from '../../apps/web/src/app/pos/page'
import { AppearanceProvider } from '../../apps/web/src/components/appearance/AppearanceProvider'

createRoot(document.getElementById('root')!).render(<AppearanceProvider><PosPage /></AppearanceProvider>)
