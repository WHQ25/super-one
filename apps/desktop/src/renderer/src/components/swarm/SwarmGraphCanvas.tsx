import { useTranslation } from 'react-i18next'
import { BeeIcon } from '@superone/chat-view/presenters/SubagentBlock'
import type { SwarmBoardMember, SwarmBoardMessage } from '@superone/shared/swarm-board-types'
import { cn } from '@superone/ui/lib/utils'
import { getMemberPalette, isTaskDoneForMember } from './swarm-board-utils'
import { HEX_R, hexPoints, type HiveLayout, type HiveWorkspace } from './swarm-graph-utils'

export type GraphMode = 'hive' | 'mentions'

interface SwarmGraphCanvasProps {
  mode: GraphMode
  zoom: number
  hiveViewBox: string
  hiveWorkspaces: HiveWorkspace[]
  hiveLayout: HiveLayout
  mentionNodes: Array<{ name: string; x: number; y: number }>
  mentionNodeMap: Map<string, { name: string; x: number; y: number }>
  visibleMessages: SwarmBoardMessage[]
  latestMessage?: SwarmBoardMessage
  membersByName: Map<string, SwarmBoardMember>
  memberColorMap: Record<string, number>
  allWorkerNames: string[]
  bornWorkers: Set<string>
  isAtLive: boolean
  doneTasks: number
  totalTasks: number
}

function ProgressHexagon({
  cx,
  cy,
  r,
  done,
  total,
  highlighted,
}: {
  cx: number
  cy: number
  r: number
  done: number
  total: number
  highlighted: boolean
}) {
  const pts = hexPoints(cx, cy, r)
  const perimeter = 6 * r
  const ratio = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0
  const dashLen = perimeter * ratio

  return (
    <g>
      <polygon
        points={pts}
        fill="rgba(148, 163, 184, 0.05)"
        stroke={highlighted ? '#f59e0b' : '#94a3b8'}
        strokeOpacity={highlighted ? 0.65 : 0.35}
        strokeWidth={1.6}
      />
      {ratio > 0 && (
        <polygon
          points={pts}
          fill="none"
          stroke="#22c55e"
          strokeWidth={1.8}
          strokeDasharray={`${dashLen.toFixed(1)} ${perimeter.toFixed(1)}`}
          strokeLinecap="round"
        />
      )}
    </g>
  )
}

export function SwarmGraphCanvas({
  mode,
  zoom,
  hiveViewBox,
  hiveWorkspaces,
  hiveLayout,
  mentionNodes,
  mentionNodeMap,
  visibleMessages,
  latestMessage,
  membersByName,
  memberColorMap,
  allWorkerNames,
  bornWorkers,
  isAtLive,
  doneTasks,
  totalTasks,
}: SwarmGraphCanvasProps) {
  const { t } = useTranslation()
  const svgWidthPercent = mode === 'hive' ? Math.round(zoom * 100) : 100

  const renderMemberEdges = (coords: Map<string, { x: number; y: number }>) =>
    visibleMessages.map((msg) => {
      const from = coords.get(msg.agent)
      if (!from) return null
      const targets = msg.mentions.includes('all') ? allWorkerNames : msg.mentions
      const isLatest = latestMessage?.seq === msg.seq
      return targets.map((target) => {
        const to = coords.get(target)
        if (!to || target === msg.agent) return null
        const dx = to.x - from.x
        const dy = to.y - from.y
        const len = Math.hypot(dx, dy) || 1
        const pad = 16
        const x1 = from.x + (dx / len) * pad
        const y1 = from.y + (dy / len) * pad
        const x2 = to.x - (dx / len) * pad
        const y2 = to.y - (dy / len) * pad
        const mx = (x1 + x2) / 2 - (dy / len) * 18
        const my = (y1 + y2) / 2 + (dx / len) * 18
        return (
          <path
            key={`${msg.seq}-${target}`}
            d={`M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`}
            fill="none"
            stroke={isLatest ? '#60a5fa' : 'currentColor'}
            strokeOpacity={isLatest ? 0.95 : 0.16}
            strokeWidth={isLatest ? 1.8 : 1}
            strokeDasharray={isLatest ? undefined : '3 3'}
            markerEnd={isLatest ? 'url(#swarm-arrow-active)' : 'url(#swarm-arrow-muted)'}
          />
        )
      })
    })

  return (
    <div className={cn('w-full', zoom > 1 && mode === 'hive' ? 'max-h-[380px] overflow-auto' : 'flex flex-col items-center justify-center')}>
      <svg
        viewBox={mode === 'hive' ? hiveViewBox : '0 0 480 350'}
        style={mode === 'hive' && zoom > 1 ? { width: `${svgWidthPercent}%` } : undefined}
        className={cn(mode === 'hive' && zoom > 1 ? 'block h-auto' : 'max-h-[340px] w-full')}
      >
        <defs>
          <marker id="swarm-arrow-active" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
            <path d="M0,0 L6,3 L0,6 Z" fill="#60a5fa" />
          </marker>
          <marker id="swarm-arrow-muted" markerWidth="5" markerHeight="5" refX="4" refY="2.5" orient="auto">
            <path d="M0,0 L5,2.5 L0,5 Z" fill="currentColor" fillOpacity="0.3" />
          </marker>
        </defs>

        {mode === 'hive' ? (
          <g>
            <ProgressHexagon
              cx={0}
              cy={0}
              r={HEX_R}
              done={doneTasks}
              total={totalTasks}
              highlighted={latestMessage?.agent === 'coordinator'}
            />

            {hiveWorkspaces.map((ws) => {
              const center = hiveLayout.workspaceCenters.get(ws.id)
              if (!center) return null
              const hasLatestActivity = Boolean(
                latestMessage &&
                  (ws.tasks.includes(latestMessage.agent) ||
                    latestMessage.mentions.some((mention) => ws.tasks.includes(mention))),
              )
              return (
                <g key={ws.id}>
                  <ProgressHexagon
                    cx={center.x}
                    cy={center.y}
                    r={HEX_R}
                    done={ws.doneCount}
                    total={ws.totalCount}
                    highlighted={hasLatestActivity}
                  />
                  <text
                    x={center.x}
                    y={center.y - 31}
                    textAnchor="middle"
                    className="fill-foreground text-[9.5px] font-semibold"
                  >
                    {ws.title.length > 18 ? `${ws.title.slice(0, 17)}…` : ws.title}
                  </text>
                  <text
                    x={center.x}
                    y={center.y - 19}
                    textAnchor="middle"
                    className="fill-muted-foreground font-mono text-[8.5px]"
                  >
                    {ws.doneCount}/{ws.totalCount}
                  </text>
                </g>
              )
            })}

            {renderMemberEdges(hiveLayout.memberCoords)}

            {hiveLayout.beePlacements.map((bee) => {
              const palette = getMemberPalette(bee.name, memberColorMap[bee.name.toLowerCase()])
              const done = isTaskDoneForMember(bee.name, visibleMessages, membersByName)
              const unborn = !isAtLive && !bornWorkers.has(bee.name)
              return (
                <g
                  key={`${bee.workspaceId}-${bee.name}`}
                  transform={`translate(${bee.x - 12}, ${bee.y - 12})`}
                  opacity={unborn ? 0.35 : 1}
                >
                  <BeeIcon color={palette.hex} width={24} height={24} />
                  <circle cx={22} cy={3} r={2.8} fill={done ? '#22c55e' : unborn ? '#94a3b8' : '#f59e0b'} />
                  <text
                    x={12}
                    y={33}
                    textAnchor="middle"
                    className="fill-muted-foreground text-[8.5px]"
                  >
                    {bee.name.length > 10 ? `${bee.name.slice(0, 9)}…` : bee.name}
                  </text>
                </g>
              )
            })}

            {hiveLayout.overflowBadges.map((badge) => (
              <g key={`${badge.workspaceId}-overflow`} transform={`translate(${badge.x}, ${badge.y})`}>
                <circle r={11} fill="rgba(148, 163, 184, 0.16)" stroke="#94a3b8" strokeOpacity={0.45} strokeWidth={1} />
                <text
                  x={0}
                  y={3.5}
                  textAnchor="middle"
                  className="fill-muted-foreground font-mono text-[8.5px] font-semibold"
                >
                  +{badge.count}
                </text>
              </g>
            ))}

            <g transform="translate(-14, -22)">
              <BeeIcon color="#f59e0b" crowned width={28} height={28} />
            </g>
            <text
              x={0}
              y={16}
              textAnchor="middle"
              className="fill-foreground text-[10px] font-semibold"
            >
              {t('swarmBoard.overview.coordinator')}
            </text>
            <text
              x={0}
              y={28}
              textAnchor="middle"
              className="fill-muted-foreground font-mono text-[9px]"
            >
              {doneTasks} of {totalTasks} done
            </text>
          </g>
        ) : (
          <g>
            {renderMemberEdges(mentionNodeMap)}
            {mentionNodes.map((node) => {
              const palette = getMemberPalette(node.name, memberColorMap[node.name.toLowerCase()])
              const isCoord = node.name === 'coordinator'
              const isSender = latestMessage?.agent === node.name
              const done = isTaskDoneForMember(node.name, visibleMessages, membersByName)
              const unborn = !isCoord && !isAtLive && !bornWorkers.has(node.name)
              return (
                <g
                  key={node.name}
                  transform={`translate(${node.x - 14}, ${node.y - 14})`}
                  opacity={unborn ? 0.35 : 1}
                >
                  {isSender && (
                    <circle
                      cx={14}
                      cy={14}
                      r={18}
                      fill="none"
                      stroke="#60a5fa"
                      strokeWidth={1.6}
                      strokeOpacity={0.75}
                    />
                  )}
                  <BeeIcon color={palette.hex} crowned={isCoord} width={28} height={28} />
                  {!isCoord && (
                    <circle cx={26} cy={3} r={3} fill={done ? '#22c55e' : unborn ? '#94a3b8' : '#f59e0b'} />
                  )}
                  <text
                    x={14}
                    y={39}
                    textAnchor="middle"
                    className="fill-muted-foreground text-[10px] font-medium"
                  >
                    @{node.name}
                  </text>
                </g>
              )
            })}
          </g>
        )}
      </svg>
    </div>
  )
}
