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
