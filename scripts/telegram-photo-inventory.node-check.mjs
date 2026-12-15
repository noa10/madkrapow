import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { checkPhotoInventory } from './check-telegram-photo-inventory.mjs'

const cmd = promisify(execFile)
const id = 'abcaf154-d6b3-4c94-9fb7-84d45bc0722c'
const other = 'abcaf154-d6b3-4c94-9fb7-84d45bc0722d'
const row = { id, name: 'Synthetic dish', price_cents: 1200, is_available: true }
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a568AAAAASUVORK5CYII=', 'base64')
// Structural fixture: baseline SOF dimensions, SOS and EOI. No decoder invoked.
const jpeg = Buffer.from('ffd8ffc0000b080001000101011100ffda0008010100003f0000ffd9', 'hex')

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(process.cwd(), '.telegram-inventory-test-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const manifest = join(dir,'approved.json')
  return { dir, manifest, rows: xs => writeFile(manifest, JSON.stringify(xs)),
    asset: (key, ext, content) => writeFile(join(dir,key + '.' + ext), content) }
}

test('CLI verifies a complete offline pickup inventory and redacts names and paths', async t => {
  const f = await fixture(t)
  await f.rows([row, { ...row, id: other }])
  await f.asset(id,'png',png)
  await f.asset(other,'jpg',jpeg)
  const { stdout, stderr } = await cmd(process.execPath,['scripts/check-telegram-photo-inventory.mjs',f.manifest,f.dir])
  assert.equal(stderr,'')
  assert.equal(stdout.includes('Synthetic dish'),false)
  assert.equal(stdout.includes(f.dir),false)
  assert.equal(JSON.parse(stdout).ready,2)
  assert.deepEqual(JSON.parse(stdout).missingItemIds,[])
})

test('rejects empty, invalid, duplicate, sold-out and missing rows', async t => {
  const f = await fixture(t)
  await f.rows([])
  assert.equal((await checkPhotoInventory(f.manifest,f.dir)).ok,false)
  await f.rows([row, row, { ...row,id:other,is_available:false }, { id:'do not output this string' }])
  const result = await checkPhotoInventory(f.manifest,f.dir)
  assert.equal(result.ok,false)
  assert.equal(result.invalidRows,1)
  assert.equal(result.duplicateRows,2)
  assert.equal(result.soldOutRows,1)
  assert.deepEqual(result.missingItemIds,[id,other])
  await f.rows([row])
  await assert.rejects(cmd(process.execPath,['scripts/check-telegram-photo-inventory.mjs',f.manifest,f.dir]), error => {
    assert.equal(error.code,1)
    assert.deepEqual(JSON.parse(error.stdout).missingItemIds,[id])
    assert.equal(JSON.parse(error.stdout).missingAssets,1)
    return true
  })
})

test('rejects invalid media, symlinks, ambiguous file pairs, and oversized assets', async t => {
  const f = await fixture(t)
  await f.rows([row])
  for (const bytes of [Buffer.alloc(5_000_001), Buffer.from('not PNG'), png.subarray(0, png.length - 1)]) {
    await f.asset(id,'png',bytes)
    assert.equal((await checkPhotoInventory(f.manifest,f.dir)).invalidAssets,1)
  }
  await f.asset(id,'png',png)
  await f.asset(id,'jpg',jpeg)
  assert.equal((await checkPhotoInventory(f.manifest,f.dir)).invalidAssets,1)
  await rm(join(f.dir,id + '.jpg'))
  await rm(join(f.dir,id + '.png'))
  await f.asset(other,'png',png)
  await symlink(join(f.dir,other + '.png'),join(f.dir,id + '.png'))
  assert.equal((await checkPhotoInventory(f.manifest,f.dir)).invalidAssets,1)
})
