export function buildTelegramApiUrl(
  method: 'sendMessage' | 'sendPhoto' | 'answerCallbackQuery' | 'setWebhook',
  token: string,
): string {
  const raw = token.trim().replace(/^bot(?=\d)/, '')
  if (!/^\d+:[\w-]+$/.test(raw)) throw new Error('Telegram bot token is not in BotFather format')
  return `https://api.telegram.org/bot${raw}/${method}`
}

export function validatedTelegramWebhookSecret(value: string | undefined): string | null {
  return value && /^[A-Za-z0-9_-]{1,256}$/.test(value) ? value : null
}
