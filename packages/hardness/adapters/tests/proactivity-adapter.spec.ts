import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Context } from '@phoenix-ai/cordis'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntimePlugin from '@phoenix-ai/dsh-tools'
import SkillRegistryPlugin from '@phoenix-ai/dsh-skill'
import HardnessRegistry from '../../hardness/src/index.ts'
import { apply } from '../src/index.ts'

describe('HARDNESS proactivity adapter integration', () => {
  it('exposes scheduled-task tools only in model-facing scopes and disposes them cleanly', async () => {
    const context = new Context()
    await context.plugin(SystemPrompt)
    await context.plugin(ToolRuntimePlugin)
    await context.plugin(SkillRegistryPlugin)
    await context.plugin(HardnessRegistry)
    context.provide('agents', { get: () => undefined } as never)
    context.provide('approval', { request: vi.fn() } as never)

    const root = await mkdtemp(join(tmpdir(),'phoenix-wake-mount-qa-'))
    let dispose: (() => void)|undefined
    try {
      dispose = await apply(context, { judgeProvider: 'spawn', modelTools: true,
        wakeLedgerPath: join(root,'wake.json'), taskLedgerPath: join(root,'tasks.json') })

      for (const name of ['ld_begin', 'ld_publish', 'ld_status', 'ld_done']) expect(context.tools.get(name)).toBeDefined()
      expect(context.tools.get('phoenix_task_create')).toBeDefined()
      expect(context.tools.get('phoenix_reminder_create')).toBeDefined()
      expect(context.tools.get('phoenix_watch_create')).toBeDefined()
      expect(context.tools.get('phoenix_task_list')).toBeDefined()
      expect(context.tools.get('phoenix_task_pause')).toBeDefined()
      expect(context.tools.get('phoenix_task_resume')).toBeDefined()
      expect(context.tools.get('phoenix_task_cancel')).toBeDefined()
      expect(context.tools.get('phoenix_task_update')).toBeDefined()
      expect(context.tools.get('phoenix_task_run_now')).toBeDefined()
      expect(context.tools.get('phoenix_wake_trigger_create')).toBeDefined()
      expect(context.tools.get('phoenix_gmail_watch_create')).toBeDefined()
      expect(context.tools.get('phoenix_gmail_watch_status')).toBeDefined()
      expect(context.tools.get('phoenix_local_file_watch_create')).toBeDefined()
      expect(context.tools.get('phoenix_local_file_watch_status')).toBeDefined()
      expect(context.tools.get('phoenix_wake_trigger_list')).toBeDefined()
      expect(context.tools.get('phoenix_wake_trigger_pause')).toBeDefined()
      expect(context.tools.get('phoenix_wake_trigger_resume')).toBeDefined()
      expect(context.tools.get('phoenix_wake_trigger_cancel')).toBeDefined()

      dispose()
      dispose=undefined
      expect(context.tools.get('phoenix_task_create')).toBeUndefined()
      expect(context.tools.get('phoenix_reminder_create')).toBeUndefined()
      expect(context.tools.get('phoenix_watch_create')).toBeUndefined()
      expect(context.tools.get('phoenix_wake_trigger_create')).toBeUndefined()
      expect(context.tools.get('phoenix_gmail_watch_create')).toBeUndefined()
      expect(context.tools.get('phoenix_local_file_watch_create')).toBeUndefined()
      expect(context.tools.get('phoenix_local_file_watch_status')).toBeUndefined()
      expect(context.tools.get('phoenix_wake_trigger_list')).toBeUndefined()
    }finally{
      dispose?.()
      await context.fiber.dispose()
      if(resolve(dirname(root))===resolve(tmpdir())&&root.includes('phoenix-wake-mount-qa-'))await rm(root,{ recursive:true,force:true })
    }
  })
})
