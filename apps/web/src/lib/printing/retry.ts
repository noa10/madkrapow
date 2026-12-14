import { getServiceClient } from '@/lib/supabase/server'
import type { PrintJob } from './ack'

/**
 * Service-role wrapper around public.retry_print_job.
 *
 * A null result means the job id does not exist. Jobs that are not `failed`
 * are returned unchanged, so a stale UI cannot reset an active job.
 */
export async function retryPrintJob(jobId: string): Promise<PrintJob | null> {
  const supabase = getServiceClient()
  const { data, error } = await supabase.rpc('retry_print_job', { p_job_id: jobId })
  if (error) throw new Error(`Failed to retry print job: ${error.message}`)
  return (data as PrintJob | null) ?? null
}

export type UncertainPrintResolution = 'reprint' | 'verified_printed'

/** Accept a deliberate staff action against the exact outcome they reviewed. */
export async function resolveUncertainPrintJob(
  jobId: string,
  resolution: UncertainPrintResolution,
  expectedUpdatedAt: string,
): Promise<PrintJob | null> {
  const supabase = getServiceClient()
  const { data, error } = await supabase.rpc('resolve_uncertain_print_job', {
    p_job_id: jobId,
    p_resolution: resolution,
    p_expected_updated_at: expectedUpdatedAt,
  })
  if (error) throw new Error(`Failed to resolve print job: ${error.message}`)
  return (data as PrintJob | null) ?? null
}
