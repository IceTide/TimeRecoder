import test from 'node:test'
import assert from 'node:assert/strict'
import { buildBreakCompletedPrompt, evaluateEndingSoonPrompt } from '../src/domain/continuousLoop'

test('evaluateEndingSoonPrompt triggers in last 60s, respects dismiss, and re-arms after extend', () => {
  // Disabled when continuousMode is off
  assert.equal(
    evaluateEndingSoonPrompt({
      continuousMode: false,
      sessionId: 1,
      mode: 'countdown',
      isPaused: false,
      plannedMin: 25,
      elapsedSec: 24 * 60 + 10,
      label: '深度开发',
      dismissedKey: null,
    }),
    null,
  )

  // Before last 1 minute -> null
  assert.equal(
    evaluateEndingSoonPrompt({
      continuousMode: true,
      sessionId: 1,
      mode: 'countdown',
      isPaused: false,
      plannedMin: 25,
      elapsedSec: 23 * 60 + 50,
      label: '深度开发',
      dismissedKey: null,
    }),
    null,
  )

  // At 55s remaining -> shows prompt
  const p1 = evaluateEndingSoonPrompt({
    continuousMode: true,
    sessionId: 1,
    mode: 'countdown',
    isPaused: false,
    plannedMin: 25,
    elapsedSec: 24 * 60 + 5,
    label: '深度开发',
    dismissedKey: null,
  })
  assert.ok(p1)
  assert.equal(p1.remainingSec, 55)
  assert.equal(p1.promptKey, '1:25')

  // Dismissed for 1:25 -> hidden
  assert.equal(
    evaluateEndingSoonPrompt({
      continuousMode: true,
      sessionId: 1,
      mode: 'countdown',
      isPaused: false,
      plannedMin: 25,
      elapsedSec: 24 * 60 + 30,
      label: '深度开发',
      dismissedKey: '1:25',
    }),
    null,
  )

  // After extending plannedMin from 25 -> 30, re-arms at 29:15 (45s remaining)
  const p2 = evaluateEndingSoonPrompt({
    continuousMode: true,
    sessionId: 1,
    mode: 'countdown',
    isPaused: false,
    plannedMin: 30,
    elapsedSec: 29 * 60 + 15,
    label: '深度开发',
    dismissedKey: '1:25',
  })
  assert.ok(p2)
  assert.equal(p2.remainingSec, 45)
  assert.equal(p2.promptKey, '1:30')

  // Paused or stopwatch -> null
  assert.equal(
    evaluateEndingSoonPrompt({
      continuousMode: true,
      sessionId: 1,
      mode: 'countdown',
      isPaused: true,
      plannedMin: 25,
      elapsedSec: 24 * 60 + 20,
      label: '深度开发',
      dismissedKey: null,
    }),
    null,
  )
  assert.equal(
    evaluateEndingSoonPrompt({
      continuousMode: true,
      sessionId: 1,
      mode: 'stopwatch',
      isPaused: false,
      plannedMin: 25,
      elapsedSec: 24 * 60 + 20,
      label: '自由正计时',
      dismissedKey: null,
    }),
    null,
  )
})

test('buildBreakCompletedPrompt carries unfinished tasks and drops completed ones', () => {
  const tasks = [
    { id: 1, title: '已完成任务', status: 'done' as const, projectId: 10 },
    { id: 2, title: '进行中任务', status: 'doing' as const, projectId: 20 },
    { id: 3, title: '待办任务', status: 'todo' as const, projectId: 20 },
  ]
  const prompt = buildBreakCompletedPrompt({
    breakKind: 'short',
    breakPlannedMin: 5,
    completedAt: 1000,
    cycle: { plannedMin: 40, taskIds: [1, 2, 3], projectId: 10 },
    tasks,
    defaultFocusMin: 25,
  })
  assert.equal(prompt.nextFocusMin, 40)
  assert.deepEqual(prompt.nextTaskIds, [2, 3])
  assert.equal(prompt.nextTaskId, 2)
  assert.equal(prompt.nextTaskCount, 2)
  assert.equal(prompt.nextProjectId, 20)
  assert.ok(prompt.nextTaskTitle?.includes('进行中任务'))

  // When all prior tasks are done, falls back to free focus cleanly
  const freePrompt = buildBreakCompletedPrompt({
    breakKind: 'long',
    breakPlannedMin: 15,
    completedAt: 2000,
    cycle: { plannedMin: 50, taskIds: [1] },
    tasks,
    defaultFocusMin: 25,
  })
  assert.equal(freePrompt.nextFocusMin, 50)
  assert.equal(freePrompt.nextTaskIds, undefined)
  assert.equal(freePrompt.nextTaskCount, 0)
  assert.equal(freePrompt.nextTaskTitle, undefined)
})
