// The old CLI accepted arbitrary destinations without checking the installation.
// Do not silently register a bot through an old deployment command.
console.error('Use node scripts/setup-telegram-pickup.ts --check and follow docs/runbooks/telegram-pickup.md.')
process.exitCode = 1
