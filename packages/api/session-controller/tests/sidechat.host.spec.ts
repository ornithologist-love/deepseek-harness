/** Plugin-seeded side chats use the ordinary Session controller. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import FileUploads from '@deepseek-ai/dsh-client-file-upload'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { snapshotSubagentDescriptor } from '@deepseek-ai/dsh-subagent'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import type { SessionRequestId } from '../src/types.ts'
import { createSessionTestController } from './test-remote.ts'

const OPTION = { provider: 'test', model: 'initial' }
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC'

async function* bytes(data: Uint8Array): AsyncIterable<Uint8Array> {
  yield data
}

it('opens a cold side chat, stages attachments, selects a model, prompts, cancels, and forks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-sidechat-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) }
  })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'logs') })
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(CommandRuntime)
  await ctx.plugin(LocalAttachmentStore, { dshHome: root })
  ctx.provide('connection', { fetch: { register: () => () => {} } } as never)
  ctx.provide('workspaceRegistry', {
    list: () => [], archivedSessionIds: [],
    registerSessionSource: () => () => {}, refreshSessionHeaders: () => Promise.resolve(),
  } as never)
  const uploads = new FileUploads(ctx)
  const controller = await createSessionTestController(ctx, {
    defaultModelSelection: () => OPTION,
    cwd: root,
    configurationDirectory: join(root, 'config'),
  })
  const adapter = new MockAdapter([textResponse('child answer'), 'hang'])
  ctx.llm.registerAdapter(['test'], adapter)
  const parentSession = SessionId('seed-source')
  ctx.sessions.create(parentSession, { meta: { cwd: root } })
  const sessionId = SessionId('side-thread')
  const descriptor = snapshotSubagentDescriptor({ mode: 'continuable', provider: 'sidechat', label: 'Side thread' })
  const seed: SessionEvent[] = [
    { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
    { type: 'user/message', seq: SessionSeq(1), time: 2, surfaceOp: 'append',
      data: createUserMessage({ content: [{ type: 'text', text: 'parent question' }], source: { kind: 'user' } }) },
    { type: 'turn/end', seq: SessionSeq(2), time: 3, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'subagent/descriptor', seq: SessionSeq(3), time: 4, data: descriptor },
  ]
  const meta = { cwd: root, parentSession, origin: 'subagent', isSeeded: true } as const
  const handle = await ctx.agents.create({
    sessionId, agentOptions: OPTION, meta, seed, inheritedEventCount: SessionLogOffset(seed.length),
  })
  await handle.dispose()
  expect(ctx.agents.get(sessionId)).toBeUndefined()

  const signal = AbortSignal.timeout(12_000)
  const address = { kind: 'session', sessionId } as const
  const frames = controller.follow({ address, activate: true }, signal)[Symbol.asyncIterator]()
  try {
    await expect(frames.next()).resolves.toMatchObject({
      value: { type: 'snapshot', header: meta, projections: { values: { sessionSeed: { inheritedEnd: 4, sidechat: true } } } },
    })
    await expect(controller.events({ address, beforeSeq: 4 }, signal)).resolves.toMatchObject({ cursor: expect.any(Number) })
    await expect(controller.selectModel({ sessionId, provider: 'test', model: 'selected' }))
      .resolves.toEqual({ selected: { provider: 'test', model: 'selected' } })

    const file = await uploads.uploadStream({ sessionId, data: bytes(Buffer.from('mock data')), name: 'fixture.txt', signal })
    expect(file.file).toMatchObject({ name: 'fixture.txt', bytes: 9 })
    expect(ctx.agents.get(sessionId)).toBeUndefined()
    const image = await uploads.uploadImageStream({ sessionId, data: bytes(Buffer.from(PNG, 'base64')), mediaType: 'image/png', signal })
    expect(image.image).toMatchObject({ width: 1, height: 1 })

    await expect(controller.prompt({
      sessionId, requestId: 'sidechat-first' as SessionRequestId, mode: 'queue',
      content: [{ type: 'text', text: 'child question' }, { type: 'file', receiptId: file.receiptId },
        { type: 'file', receiptId: image.receiptId }],
    }, signal)).resolves.toEqual({ accepted: true })
    const agent = ctx.agents.get(sessionId)!
    await agent.whenIdle()
    expect(adapter.requests[0]?.model).toBe('selected')
    let next = await frames.next()
    while (!next.done && !(next.value.type === 'event' && next.value.event.type === 'turn/end')) next = await frames.next()
    expect(next).toMatchObject({ value: { event: { data: { turn: 2, reason: { kind: 'completed' } } } } })

    await controller.prompt({
      sessionId, requestId: 'sidechat-stop' as SessionRequestId, mode: 'queue',
      content: [{ type: 'text', text: 'stop this turn' }],
    }, signal)
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    expect(controller.cancel({ sessionId })).toEqual({ accepted: true })
    await agent.whenIdle()

    const fork = await controller.fork({ sessionId })
    const child = ctx.sessions.get(fork.sessionId)
    expect(child?.header.origin).toBeUndefined()
    expect(child?.header.parentSession).toBeUndefined()
    const rows = (await controller.list({}, signal)).items
    expect(rows.find(row => row.sessionId === sessionId)).toMatchObject({ origin: 'subagent', parentSessionId: parentSession })
    expect(rows.find(row => row.sessionId === fork.sessionId)).not.toHaveProperty('origin')
  } finally {
    await frames.return?.()
  }

  const delegated = ctx.sessions.create(SessionId('delegated-child'), {
    meta, seed, inheritedEventCount: SessionLogOffset(seed.length),
  })
  delegated.append('subagent/descriptor', descriptor)
  await expect(controller.events({ address: { kind: 'session', sessionId: delegated.id } }, signal))
    .rejects.toMatchObject({ code: 'session/agent-busy' })
  await expect(uploads.uploadStream({ sessionId: delegated.id, data: bytes(Buffer.from([1])), signal }))
    .rejects.toThrow('Subagent conversations do not accept uploads')
}, 15_000)
