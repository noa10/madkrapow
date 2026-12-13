const UNCERTAIN_PREFIX = 'PRINT_OUTCOME_UNCERTAIN:'

export function isUncertainPrint(error: string | null | undefined): boolean {
  return typeof error === 'string' && error.startsWith(UNCERTAIN_PREFIX)
}
