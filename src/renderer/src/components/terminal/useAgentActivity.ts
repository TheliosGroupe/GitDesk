// Live working / waiting state of the running agents (cheap: no git call behind it).

import { useEffect, useState } from 'react'
import type { AgentActivity } from '../../../../shared/features/terminal'

export function useAgentActivity(): Map<string, AgentActivity> {
  const [list, setList] = useState<AgentActivity[]>([])
  useEffect(() => {
    let live = true
    window.api.agentActivity().then(
      (l) => live && setList(l),
      () => {}
    )
    const off = window.api.on('agents:activity', setList)
    return () => {
      live = false
      off()
    }
  }, [])
  return new Map(list.map((a) => [a.sessionId, a]))
}

/** How many agents wait for the user. */
export function waitingCount(activity: Map<string, AgentActivity>): number {
  let n = 0
  for (const a of activity.values()) if (a.state === 'waiting') n++
  return n
}
