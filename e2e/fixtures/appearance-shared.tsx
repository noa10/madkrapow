import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AppearanceProvider } from '@/components/appearance/AppearanceProvider'
import { ProviderBadges } from '@/components/orders/ProviderBadges'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { Skeleton } from '@/components/ui/Skeleton'
import { ToastContainer } from '@/components/ui/ToastContainer'
import { Tooltip } from '@/components/ui/Tooltip'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItemDestructive, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useToastStore } from '@/stores/toast'

function SharedFixture() {
  const [confirmOpen, setConfirmOpen] = useState(false)
  const addToast = useToastStore((store) => store.addToast)

  return (
    <main style={{ maxWidth: 480, margin: '32px auto', display: 'grid', gap: 16 }}>
      <h1>Shared appearance fixture</h1>
      <ProviderBadges order={{ status: "paid", payment_method: "cash", delivery_type: "self_pickup" }} />
      <Input aria-label="Synthetic invalid field" aria-invalid="true" />
      <Textarea aria-label="Synthetic invalid notes" aria-invalid="true" />
      <Select defaultValue="one">
        <SelectTrigger aria-label="Synthetic choices" aria-invalid="true" />
        <SelectContent>
          <SelectItem value="one">Choice one</SelectItem>
          <SelectItem value="two">Choice two</SelectItem>
        </SelectContent>
      </Select>
      <div data-testid="sample-checkbox"><Checkbox label="Synthetic checkbox" /></div>
      <div data-testid="sample-switch"><Switch aria-label="Synthetic switch" /></div>
      <Tooltip content="Keyboard tooltip">
        <Button type="button" variant="outline">Focus for help</Button>
      </Tooltip>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button>Open sample menu</Button></DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItemDestructive>Remove sample option</DropdownMenuItemDestructive>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button type="button" onClick={() => setConfirmOpen(true)}>Open confirmation</Button>
      <Button type="button" onClick={() => addToast({
        type: 'warning', title: 'Synthetic warning', description: 'Synthetic details', duration: 0,
        action: { label: 'Review sample', onClick() {} },
      })}>Show synthetic warning</Button>
      <Skeleton data-testid="sample-skeleton" style={{ height: 32 }} />
      <ConfirmModal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => setConfirmOpen(false)}
        title="Confirm synthetic setting"
        description="Nothing will be sent."
        variant="danger"
        requireNote
        noteMinLength={3}
      />
      <ToastContainer />
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <AppearanceProvider><SharedFixture /></AppearanceProvider>
)
