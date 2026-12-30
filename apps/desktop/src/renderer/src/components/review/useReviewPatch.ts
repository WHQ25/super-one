import { useEffect, useState } from 'react'
import type { ReviewDetail, ReviewPatchPage } from '@superone/shared/review-types'

const cache = new Map<string, ReviewPatchPage>()
const pending = new Map<string, Promise<ReviewPatchPage>>()

function readPage(key: string, detail: ReviewDetail, offset: number) {
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return Promise.resolve(hit)
  }
  const request = pending.get(key)
  if (request) return request
  const load = window.app.getReviewPatch(detail, offset).then(page => {
    if (page.patch.length <= 256 * 1024) {
      cache.set(key, page)
      if (cache.size > 24) cache.delete(cache.keys().next().value!)
    }
    return page
  }).finally(() => pending.delete(key))
  pending.set(key, load)
  return load
}

export function useReviewPatch(detail: ReviewDetail | undefined, enabled: boolean) {
  const identity = JSON.stringify(detail)
  const [position, setPosition] = useState({ identity, offsets: [0] })
  if (position.identity !== identity) setPosition({ identity, offsets: [0] })
  const offsets = position.offsets
  const offset = offsets.at(-1)!
  const [attempt, setAttempt] = useState(0)
  const key = enabled && detail ? JSON.stringify([identity, offset, attempt]) : ''
  const [result, setResult] = useState<{ key: string; page?: ReviewPatchPage }>({ key: '' })
  if (!key && result.key) setResult({ key: '' })

  useEffect(() => {
    if (!key || !detail || result.key === key) return
    let stale = false
    void readPage(key, detail, offset).then(
      page => { if (!stale) setResult({ key, page }) },
      () => { if (!stale) setResult({ key }) },
    )
    return () => { stale = true }
  }, [detail, offset, key, result.key])

  const page = key && result.key === key ? result.page : undefined
  const next = page?.next
  return {
    patch: page?.patch,
    loading: !!key && result.key !== key,
    failed: !!key && result.key === key && !page,
    retry: () => setAttempt(value => value + 1),
    section: offsets.length,
    previous: offsets.length === 1 ? null : () => setPosition({ identity, offsets: offsets.slice(0, -1) }),
    next: next === undefined ? null : () => setPosition({ identity, offsets: [...offsets, next] }),
  }
}
