import { after } from 'next/server'

/**
 * Run a task after the response has been sent.
 *
 * Next's `after` keeps the serverless invocation alive for the provider call
 * without making the staff member wait for it. Kept in its own module so route
 * tests can capture the scheduled task without booting a request scope.
 */
export function scheduleAfterResponse(task: () => Promise<void>): void {
  after(task)
}
