import { notFound } from 'next/navigation'
import { telegramDeployment } from '@/lib/bots/telegram-deployment'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Pickup payment', robots: { index: false, follow: false } }

// A browser redirect is not a payment confirmation. Keep the customer out of
// the unrelated storefront cart, and disclose no order fields or payment link.
export default async function BotPaymentReturn({ params }: { params: Promise<{ result: string }> }) {
  const { result } = await params
  const deployment = telegramDeployment()
  if (!deployment || !['success', 'back'].includes(result)) notFound()
  return (
    <main className="mx-auto max-w-md space-y-4 px-6 py-16">
      <p className="text-sm font-medium">Mad Krapow · {deployment.mode === 'production' ? 'Pickup' : 'Test pickup'}</p>
      <h1 className="text-2xl font-bold">Return to your order chat</h1>
      <p>{result === 'success'
        ? 'This page doesn’t confirm payment. Go back to the chat where you ordered to check its status. Please don’t pay again while payment is being verified. Wait for the ready message before heading over.'
        : 'Leaving this page doesn’t cancel an order. Go back to the chat where you ordered to check its status, resume payment, or cancel if still unpaid.'}</p>
    </main>
  )
}
