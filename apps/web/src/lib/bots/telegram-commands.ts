/** Staging and public discovery share the same command labels. Payment and
 * cancellation stay contextual; neither may be triggered by browsing. */
export const TELEGRAM_PICKUP_COMMANDS = [
  { command: 'menu', description: 'Browse pickup food' },
  { command: 'cart', description: 'View your cart' },
  { command: 'status', description: 'Track your pickup' },
  { command: 'help', description: 'Get help' },
] as const

export const TELEGRAM_PICKUP_HELP = [
  ...TELEGRAM_PICKUP_COMMANDS.map(({ command, description }) => '/' + command + ' — ' + description),
  'Already checking out? Use the Resume payment or Cancel checkout buttons.',
].join('\n')
