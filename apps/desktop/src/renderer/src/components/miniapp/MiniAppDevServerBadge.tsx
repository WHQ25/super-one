import { useEffect, useState } from 'react'
import { Zap } from 'lucide-react'
import { useTranslation } from 'react-i18next'

const POLL_MS = 3_000

function useMiniAppDevServer(appId: string, environmentId?: string, projectId?: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const check = () => {
      if (environmentId && window.miniapp.envDevServer) {
        void window.miniapp.envDevServer({ environmentId, projectId: projectId ?? null, appId }).then((status) => {
          if (!cancelled) setUrl(status.running ? (status.origin ?? (status.port ? `http://127.0.0.1:${status.port}` : null)) : null)
        }, () => {})
        return
      }
      void window.miniapp.devServer(appId).then((next) => {
        if (!cancelled) setUrl(next)
      }, () => {})
    }
    check()
    const timer = setInterval(check, POLL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [appId, environmentId, projectId])

  return url
}

export function MiniAppDevServerBadge({
  appId,
  environmentId,
  projectId,
}: {
  appId: string
  environmentId?: string
  projectId?: string | null
}) {
  const { t } = useTranslation()
  const url = useMiniAppDevServer(appId, environmentId, projectId)
  if (!url) return null
  const label = t('activity.miniAppDevServer', { url })
  return (
    <span
      data-miniapp-dev-server=""
      role="img"
      aria-label={label}
      title={label}
      className="ml-0.5 flex size-4 shrink-0 items-center justify-center text-success"
    >
      <Zap className="size-3" />
    </span>
  )
}
