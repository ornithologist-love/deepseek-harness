/** Session seed facts for conversation display and side-chat routing. */

import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionHeader } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import { foldSubagentDescriptor } from '@deepseek-ai/dsh-subagent'
import { z } from 'zod'
import type { SessionSeed } from './types.ts'

const viewSchema: z.ZodType<SessionSeed> = z.object({
  inheritedEnd: z.number().int().nonnegative().nullable(),
  sidechat: z.boolean(),
})

const stateSchema = z.object({
  view: viewSchema,
  sidechatDescriptor: z.number().int().nonnegative().nullable(),
})

/** Accumulate the final inherited cut and the adjacent side-chat creation descriptor. */
export const sessionSeedProjection = {
  key: 'sessionSeed',
  stateSchema,
  stateVersion: 1,
  init: () => ({ view: { inheritedEnd: null, sidechat: false }, sidechatDescriptor: null }),
  apply: (state, event) => {
    if (event.type === 'subagent/descriptor') {
      let sidechatDescriptor: number | null = null
      try {
        const descriptor = foldSubagentDescriptor([event])
        if (descriptor?.mode === 'continuable' && descriptor.provider === 'sidechat') {
          sidechatDescriptor = event.seq
        }
      } catch (_invalidDescriptor) {
        // A malformed descriptor cannot grant ordinary-session routing.
      }
      return {
        view: state.view.sidechat ? { ...state.view, sidechat: false } : state.view,
        sidechatDescriptor,
      }
    }
    if (event.type !== 'session/end-seed' || event.data.inherited !== true) return state
    return {
      view: { inheritedEnd: event.seq, sidechat: state.sidechatDescriptor === event.seq - 1 },
      sidechatDescriptor: null,
    }
  },
  wire: { viewSchema, view: state => state.view, summary: false },
} satisfies ProjectionDefinition<'sessionSeed', z.infer<typeof stateSchema>>

/**
 * Check the host-derived seed identity against the Session's own inherited cut.
 * @param header - durable Session metadata.
 * @param inheritedEventCount - exact inherited prefix length.
 * @param seed - seed facts from the same Session cut.
 * @returns whether the child uses ordinary conversation routing.
 */
function isSidechat(header: SessionHeader, inheritedEventCount: number, seed: SessionSeed | undefined): boolean {
  return header.origin === 'subagent' && header.parentSession !== undefined && header.isSeeded === true
    && seed?.sidechat === true && seed.inheritedEnd === inheritedEventCount
}

/**
 * Check whether an observed Session belongs to delegated subagent routing.
 * @param observation - Session metadata and its exact projections.
 * @returns whether generic control must defer to the subagent runtime.
 */
export function hasObservedSubagentOwner(observation: SessionObservation): boolean {
  const { header, inheritedEventCount, projections } = observation
  return header.origin === 'subagent' && !isSidechat(header, inheritedEventCount, projections?.values.sessionSeed)
}

/**
 * Check whether an attached Session belongs to delegated subagent routing.
 * @param ctx - Host context with the registered seed projection.
 * @param session - attached Session.
 * @returns whether generic control must defer to the subagent runtime.
 */
export function hasLiveSubagentOwner(ctx: Context, session: Session): boolean {
  if (session.header.origin !== 'subagent') return false
  const seed = ctx.sessionProjections.snapshot(session, ['sessionSeed']).values.sessionSeed
  return !isSidechat(session.header, session.inheritedEventCount, seed)
}
