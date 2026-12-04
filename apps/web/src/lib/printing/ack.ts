import { getServiceClient } from '@/lib/supabase/server'
import type { PrintJobType } from './jobs'

export type PrintJobStatus = 'pending' | 'printing' | 'printed' | 'failed'

export interface PrintJob {
  id: string
  order_id: string
  job_type: PrintJobType
  status: PrintJobStatus
  attempts: number
  available_at: string
  locked_until: string | null
  printed_at: string | null
  last_error: string | null
  claimed_by: string | null
  claim_token: string | null
  created_at: string
  updated_at: string
}

/**
 * Service-role wrapper around public.ack_print_job.
 *
 * `claimToken` must be the token returned by the claim that leased this job.
 * A null result means the job id does not exist. Acks for jobs that are not
 * currently `printing`, or whose token is stale (a reclaim minted a new one),
 * return the row unchanged, so callers may retry an ack without changing
 * state — and a late ack can never mark a job another client is printing.
 */
export async function ackPrintJob(
  jobId: string,
  success: boolean,
  error: string | null,
  claimToken: string | null
): Promise<PrintJob | null> {
  const supabase = getServiceClient()
  const { data, error: rpcError } = await supabase.rpc('ack_print_job', {
    p_job_id: jobId,
    p_success: success,
    p_error: error,
    p_claim_token: claimToken,
  })
  if (rpcError) throw new Error(`Failed to acknowledge print job: ${rpcError.message}`)
  return (data as PrintJob | null) ?? null
}
