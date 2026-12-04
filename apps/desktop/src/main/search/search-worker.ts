import { parentPort, workerData } from 'node:worker_threads'
import Database from 'better-sqlite3'
import { searchLocalSessionContent } from '../db/db-session-content-search'
import { searchBotMessages } from '../bots/bot-message-search'

type WorkerRequest =
  | { id: number; kind: 'session-content'; query: string; limit?: number; projectPaths?: string[] }
  | { id: number; kind: 'bot-messages'; query: string; limit?: number }

const dbPath = (workerData as { dbPath?: string } | undefined)?.dbPath
let db: Database.Database | null = null

function getReadOnlyDb(): Database.Database {
  if (db) return db
  if (!dbPath) throw new Error('Missing dbPath')
  db = new Database(dbPath, { readonly: true, fileMustExist: true })
  db.pragma('busy_timeout = 2000')
  return db
}

parentPort?.on('message', (req: WorkerRequest) => {
  try {
    const handle = getReadOnlyDb()
    if (req.kind === 'session-content') {
      const data = searchLocalSessionContent(req.query, req.limit, req.projectPaths, handle)
      parentPort?.postMessage({ id: req.id, ok: true, data })
      return
    }
    if (req.kind === 'bot-messages') {
      const data = searchBotMessages(req.query, req.limit, handle)
      parentPort?.postMessage({ id: req.id, ok: true, data })
    }
  } catch (error) {
    parentPort?.postMessage({
      id: req.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    })
  }
})
