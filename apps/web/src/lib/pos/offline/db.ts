import type { PosLocalSale } from './model'

const DB_NAME = 'madkrapow-pos-outbox-v1'
let opening: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (opening) return opening
  opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      const sales = request.result.createObjectStore('sales', { keyPath: 'id' })
      sales.createIndex('staffId', 'staffId')
      request.result.createObjectStore('snapshots')
    }
    request.onblocked = () => reject(new Error('Another POS tab is blocking local storage.'))
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        opening = null
      }
      resolve(db)
    }
  }).catch((error) => {
    opening = null
    throw error
  })
  return opening
}

async function transaction<T>(
  store: 'sales' | 'snapshots',
  mode: IDBTransactionMode,
  execute: (store: IDBObjectStore, done: (value: T) => void) => void
): Promise<T> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = mode === 'readwrite'
      ? db.transaction(store, mode, { durability: 'strict' })
      : db.transaction(store, mode)
    let value: T
    tx.oncomplete = () => resolve(value)
    tx.onabort = () => reject(tx.error ?? new Error('Local transaction aborted.'))
    tx.onerror = () => reject(tx.error ?? new Error('Local transaction failed.'))
    execute(tx.objectStore(store), (next) => { value = next })
  })
}

export function putDraft(sale: PosLocalSale): Promise<void> {
  return transaction<boolean>('sales', 'readwrite', (store, done) => {
    const owned = store.index('staffId').getAll(sale.staffId)
    owned.onsuccess = () => {
      if ((owned.result as PosLocalSale[]).some((prior) => prior.status === 'awaiting_cash')) {
        done(false)
      } else {
        store.add(sale).onsuccess = () => done(true)
      }
    }
  }).then((saved) => {
    if (!saved) throw new Error('Resolve the unfinished sale before preparing another one.')
  })
}

export function updateSale(
  id: string,
  staffId: string,
  change: (sale: PosLocalSale) => PosLocalSale | null
): Promise<PosLocalSale | null> {
  return transaction('sales', 'readwrite', (store, done) => {
    const request = store.get(id)
    request.onsuccess = () => {
      const current = request.result as PosLocalSale | undefined
      if (!current || current.staffId !== staffId) {
        done(null)
        return
      }
      const next = change(current)
      if (next === null) store.delete(id)
      else if (next !== current) store.put(next)
      done(next)
    }
  })
}

export function salesForStaff(staffId: string): Promise<PosLocalSale[]> {
  return transaction('sales', 'readonly', (store, done) => {
    const request = store.index('staffId').getAll(staffId)
    request.onsuccess = () => {
      done((request.result as PosLocalSale[]).sort((a, b) => a.startedAt.localeCompare(b.startedAt)))
    }
  })
}

export function savePosSnapshot<T>(staffId: string, snapshot: T): Promise<void> {
  return transaction('snapshots', 'readwrite', (store, done) => {
    store.put(snapshot, staffId).onsuccess = () => done(undefined)
  })
}

export function readPosSnapshot<T>(staffId: string): Promise<T | undefined> {
  return transaction('snapshots', 'readonly', (store, done) => {
    const request = store.get(staffId)
    request.onsuccess = () => done(request.result as T | undefined)
  })
}

/** Keep unresolved cash or print work indefinitely; prune only completed sales. */
export function pruneCompletedSales(staffId: string, beforeIso: string): Promise<void> {
  return transaction('sales', 'readwrite', (store, done) => {
    const request = store.index('staffId').getAll(staffId)
    request.onsuccess = () => {
      for (const sale of request.result as PosLocalSale[]) {
        if (sale.status === 'synced' && sale.jobs.every((job) => job.state === 'sent') &&
            (sale.request?.sold_at ?? sale.startedAt) < beforeIso) store.delete(sale.id)
      }
      done(undefined)
    }
  })
}
