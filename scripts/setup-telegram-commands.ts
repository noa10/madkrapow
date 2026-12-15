// Operator tool; Node 24+. Default is offline and no real provider calls are
// made by tests. The native menu is scoped to one explicit staging tester chat.
import { pathToFileURL } from 'node:url'
import { open, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { telegramRuntimeProfile } from '../apps/web/src/lib/bots/telegram-profile.ts'
import { TELEGRAM_PICKUP_COMMANDS } from '../apps/web/src/lib/bots/telegram-commands.ts'
import { manageTelegramPickup } from './setup-telegram-pickup.ts'

export async function manageTelegramCommands(args: string[], env: NodeJS.ProcessEnv, send: typeof fetch = fetch) {
  const profile = telegramRuntimeProfile(env)
  if (!profile || profile.mode !== 'staging' || profile.access !== 'invite') throw Error('Dedicated staging only')
  if (!args.length || args.length === 1 && args[0] === '--check') {
    return { checked: 'local only', mode: 'staging', commands: TELEGRAM_PICKUP_COMMANDS }
  }
  const register = args[0] === '--register=staging'
  const restore = args[0] === '--restore=staging'
  const writes = register || restore
  const chat = args[1]?.match(/^--chat=([1-9][0-9]*)$/)?.[1]
  const backup = args[2]?.match(/^--backup=(.+)$/)?.[1]
  if (args.length !== (writes ? 3 : 2) || (!writes && args[0] !== '--verify=staging') ||
      (writes && !backup) || !chat ||
      !Number.isSafeInteger(Number(chat)) ||
      !env.TELEGRAM_ALLOWED_USER_IDS?.split(',').some(id => id.trim() === chat)) throw Error('Explicit approved tester required')
  if (writes && !profile.paused) throw Error('Pause staging before changing commands')

  // Confirms exact bot identity, Stripe sandbox, paused/access state when
  // required, DB binding and intended registered webhook without changing it.
  await manageTelegramPickup(['--verify=staging'], env, send)
  const chat_id = Number(chat)
  const scope = { type: 'chat', chat_id }
  const tg = async (method: string, params: object) => {
    const response = await send('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN?.trim() + '/' + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
      redirect: 'error', signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw Error('Telegram unavailable')
    const body = await response.json()
    if (body?.ok !== true) throw Error('Telegram unavailable')
    return body.result
  }
  const person = await tg('getChat', { chat_id })
  if (person?.type !== 'private' || person.id !== chat_id) throw Error('Private tester chat not established')

  const commandParams = { scope, language_code: '' }
  const sameCommands = (current: unknown) => Array.isArray(current) &&
    current.length === TELEGRAM_PICKUP_COMMANDS.length &&
    TELEGRAM_PICKUP_COMMANDS.every((command, i) =>
      current[i]?.command === command.command && current[i]?.description === command.description)
  const read = async () => ({
    commands: await tg('getMyCommands', commandParams),
    menu: await tg('getChatMenuButton', { chat_id }),
  })
  const matching = (current: unknown, expected: 'configured' | 'empty') =>
    expected === 'configured' ? sameCommands(current) : Array.isArray(current) && current.length === 0
  let previous = await read()
  if (writes) {
    // Do not overwrite custom commands or a Mini App menu. Re-running with
    // identical settings is safe, including after an interrupted response.
    if (!Array.isArray(previous.commands) || (previous.commands.length > 0 && !sameCommands(previous.commands)) ||
        !['commands', 'default'].includes(previous.menu?.type)) throw Error('Existing tester customization')
    const identity = { version: 1, binding: profile.binding, chat_id }
    let targetCommands: 'configured' | 'empty' = 'configured'
    let targetMenu: 'commands' | 'default' = 'commands'
    if (register) {
      // Save only the overwritten chat scope, no token or provider response.
      await writeFile(backup!, JSON.stringify({ ...identity,
        commands: sameCommands(previous.commands) ? 'configured' : 'empty',
        menu: previous.menu.type,
      }) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    } else {
      const file = await open(backup!, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stat = await file.stat()
        if (!stat.isFile() || stat.size > 1024 || (stat.mode & 0o077) !== 0) throw Error('Invalid private backup')
        const saved = JSON.parse(await file.readFile('utf8'))
        if (saved?.version !== identity.version || saved.binding !== identity.binding || saved.chat_id !== chat_id ||
            !['configured', 'empty'].includes(saved.commands) || !['commands', 'default'].includes(saved.menu)) {
          throw Error('Backup does not belong to this staging tester')
        }
        targetCommands = saved.commands
        targetMenu = saved.menu
      } finally {
        await file.close()
      }
    }
    if (!matching(previous.commands, targetCommands) && (
        targetCommands === 'configured'
          ? await tg('setMyCommands', { ...commandParams, commands: TELEGRAM_PICKUP_COMMANDS })
          : await tg('deleteMyCommands', commandParams)
    ) !== true) throw Error('Command change could not be confirmed')
    if (previous.menu.type !== targetMenu &&
        await tg('setChatMenuButton', { chat_id, menu_button: { type: targetMenu } }) !== true) {
      throw Error('Menu button change could not be confirmed')
    }
    previous = await read()
    if (!matching(previous.commands, targetCommands) || previous.menu?.type !== targetMenu) throw Error('Command readback mismatch')
  } else if (!sameCommands(previous.commands) || previous.menu?.type !== 'commands') {
    throw Error('Command readback mismatch')
  }
  return { checked: register ? 'registered and verified' : restore ? 'restored and verified' : 'registered settings',
    mode: 'staging', ...(restore ? {} : { commands: TELEGRAM_PICKUP_COMMANDS }) }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  manageTelegramCommands(process.argv.slice(2), process.env).then(result => console.log(JSON.stringify(result))).catch(() => {
    console.error('Staging Commands check failed. Verify the approved private chat, webhook, configured identity and menu settings. No automatic retry.')
    process.exitCode = 1
  })
}
