import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { FINIX_GALLERIES, galleryFor, faviconSource } from '../src/client/chat/finix-galleries.ts'
import { mascotPose, nextThinkingGesture, THINKING_GESTURES } from '../src/client/chat/LivingMascot.tsx'
import type { TurnActivity, TurnProgress } from '../src/client/chat/turn-progress.ts'

describe('PHOENIX Living Mascot', () => {
  it('maps the real activity projection to stable poses', () => {
    const expected = {
      preparing: 'ready', thinking: 'thinking', searching: 'search',
      browsing: 'browse', reading: 'read', writing: 'code',
      executing: 'code', 'generating-image': 'paint',
      'running-tools': 'tools', verifying: 'verify',
    } as const
    for (const [activity, pose] of Object.entries(expected)) {
      expect(mascotPose({ phase: 'running-tools', activity: activity as TurnActivity })).toBe(pose)
    }
  })

  it('uses explicit tool identity for specialized accessories, not guesses', () => {
    const progress: TurnProgress = { phase: 'running-tools', activity: 'running-tools' }
    expect(mascotPose({ ...progress, detail: 'mcp__calculator__calculate' })).toBe('calculate')
    expect(mascotPose({ ...progress, detail: 'mcp__audio__transcribe' })).toBe('listen')
    expect(mascotPose({ ...progress, detail: 'mcp__audio__text_to_speech' })).toBe('talk')
    expect(mascotPose({ ...progress, detail: 'todo_write' })).toBe('plan')
    expect(mascotPose({ ...progress, detail: 'unknown_tool' })).toBe('tools')
    expect(mascotPose({ phase: 'thinking', activity: 'thinking', detail: 'calculator' })).toBe('thinking')
  })

  it('uses the mascot in the real shared status and image card without an animated logo', () => {
    const flow = readFileSync(new URL('../src/client/chat/ToolActivityFlow.tsx', import.meta.url), 'utf8')
    expect(flow).toContain('<LivingMascot pose={mascotPose(progress)} activity={progress.activity}')
    expect(flow).toContain('<LivingMascot pose="paint" activity={progress.activity}')
    expect(flow).not.toContain('<LivingMascot pose="paint" large />')
    expect(flow).not.toContain('<PhoenixLogo')
    const css = readFileSync(new URL('../src/client/chat/ChatView.module.css', import.meta.url), 'utf8')
    expect(css).toContain(".livingStatus[data-centered='true']")
    expect(css).toContain('.livingMascot, .livingMascot * { animation: none !important; }')
  })

  it('animates preparing, thinking and real tool poses without changing the mascot layout', () => {
    const css = readFileSync(new URL('../src/client/chat/ChatView.module.css', import.meta.url), 'utf8')
    const rig = readFileSync(new URL('../src/client/chat/LivingMascot.tsx', import.meta.url), 'utf8')
    expect(css).toContain("[data-mascot-pose='ready'] .mascotHead { animation: finix-curiosity")
    expect(css).toContain("[data-mascot-pose='ready'] .mascotWingRight { animation: finix-chin")
    expect(css).toContain("[data-mascot-pose='ready'] .mascotBody { animation: finix-prepare")
    expect(css).toContain("[data-mascot-pose='search'] .mascotProp { animation: finix-inspect")
    expect(css).toContain("[data-mascot-pose='settled'] .mascotBody { animation: finix-settle")
    expect(css).toContain("[data-mascot-pose='celebrate'] .mascotShadow { animation: finix-shadow")
    for (const part of ['mascotCrest', 'mascotFootLeft', 'mascotFootRight', 'mascotShadow', 'mascotPage']) {
      expect(rig).toContain('css.' + part)
      expect(css).toContain('.' + part)
    }
    expect(rig).toContain('viewBox="0 0 120 108"')
    expect(css).toContain('.livingMascot, .livingMascot * { animation: none !important; }')
    expect(css).toContain('.mascotPage { opacity: 0; }')
  })
})


describe('Long thinking gesture variety', () => {
  it('offers forty decorative variants without immediately repeating one', () => {
    expect(THINKING_GESTURES).toHaveLength(40)
    for (const gesture of THINKING_GESTURES) {
      for (let i = 0; i < THINKING_GESTURES.length - 1; i++) {
        const next = nextThinkingGesture(gesture, (i + .5) / (THINKING_GESTURES.length - 1))
        expect(THINKING_GESTURES).toContain(next)
        expect(next).not.toBe(gesture)
      }
    }
  })
  it('keeps variations isolated to cognitive activity and cleans up local scheduling', () => {
    const rig = readFileSync(new URL('../src/client/chat/LivingMascot.tsx', import.meta.url), 'utf8')
    const css = readFileSync(new URL('../src/client/chat/ChatView.module.css', import.meta.url), 'utf8')
    expect(rig).toContain("data-thinking-gesture={pose === 'thinking' ? gesture : undefined}")
    expect(rig).toContain('useGalleryScene(gallery)')
    expect(rig).toContain('selection.gallery === gallery')
    expect(rig).toContain('}, [gallery, opening])')
    expect(rig).toContain('clearTimeout(timer)')
    expect(rig).toContain('prefers-reduced-motion: reduce')
    for (const gesture of THINKING_GESTURES.filter(value => value !== 'ponder')) expect(css).toContain("[data-thinking-gesture='" + gesture + "']")
  })
})


it('choreographs object contact rather than only rocking the mascot', () => {
  const css = readFileSync(new URL('../src/client/chat/ChatView.module.css', import.meta.url), 'utf8')
  const rig = readFileSync(new URL('../src/client/chat/LivingMascot.tsx', import.meta.url), 'utf8')
  for (const motion of ['finix-lift-cup', 'finix-write-line', 'finix-fit-piece', 'finix-launch-plane', 'finix-slide-beads']) expect(css).toContain('@keyframes ' + motion)
  expect(rig).toContain('css.mascotInk')
  expect(rig).toContain('css.mascotContactSpark')
  expect(css).toContain('stroke-dashoffset: 0')
})


it('shuffles the full decorative repertoire without repeating until the deck is exhausted', () => {
  const rig = readFileSync(new URL('../src/client/chat/LivingMascot.tsx', import.meta.url), 'utf8')
  expect(rig).toContain('remaining.splice(index, 1)')
  expect(rig).toContain('remaining = scenes.filter(scene => scene !== previous)')
  expect(rig).toContain('schedule(3500)')
  expect(rig).toContain('schedule(5500 + Math.floor(Math.random() * 2500))')
  expect(rig).toContain('css.mascotSceneGrip')
  expect(rig).toContain('css.mascotSceneEffect')
})


it('keeps the entertainment repertoire related to thinking', () => {
  expect(THINKING_GESTURES).toEqual(expect.arrayContaining(["weigh-options","timeline","connect-ideas","revise-draft","compare-cards","chart","question-cards","evidence-files","calculator"]))
  for (const offTopic of ["coffee","hourglass","orbit","paper","flower","top","bubbles","watering","music-box"]) expect(THINKING_GESTURES).not.toContain(offTopic)
})


it('keeps thinking the same standard size as verification and reserves large sizing for explicit large cards', () => {
  const css = readFileSync(new URL('../src/client/chat/ChatView.module.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.livingMascot\s*\{[^}]*width:\s*58px;[^}]*height:\s*52px;/)
  expect(css).not.toMatch(/\.livingMascot\[data-mascot-pose='thinking'\][^{]*\{[^}]*\b(?:width|height):/)
  expect(css).toMatch(/\.livingMascot\s*\{[^}]*overflow:\s*hidden;/)
  expect(css).toContain(".livingMascot:not([data-large='true']) .mascotBody { animation: none; transform: none; }")
  expect(css).toContain(".livingMascot[data-large='true']")
})

it('adds ten object-based cognitive mini-scenes', () => {
  const rig = readFileSync(new URL('../src/client/chat/LivingMascot.tsx', import.meta.url), 'utf8')
  for (const scene of ["sort-notes","decision-tree","highlight-text","test-tubes","measure","sort-evidence","debug","sequence","cross-reference","assemble-model"]) {
    expect(THINKING_GESTURES).toContain(scene)
    expect(rig).toContain("gesture === '" + scene + "'")
  }
})


it('keeps scene galleries tied to the actual activity', () => {
  expect(galleryFor('ready')).toBe('preparing')
  expect(galleryFor('verify')).toBe('verifying')
  expect(galleryFor('browse')).toBe('browsing')
  expect(galleryFor('search', 'searching', 'web_search')).toBe('browsing')
  expect(galleryFor('search', 'searching', 'grep')).toBe('searching')
  expect(galleryFor('code', 'writing', 'write_file')).toBe('writing')
  expect(galleryFor('code', 'executing', 'terminal')).toBe('coding')
  expect(galleryFor('tools', 'running-tools', 'computer_use')).toBe('desktop')
  expect(galleryFor('tools', 'running-tools', 'spreadsheet')).toBe('data')
  expect(galleryFor('paint')).toBe('painting')
  expect(FINIX_GALLERIES.browsing.every(scene => scene.startsWith('screen-'))).toBe(true)
  for (const scene of THINKING_GESTURES) expect(Object.values(FINIX_GALLERIES).flat()).toContain(scene)
})

it('derives only direct public HTTPS favicon candidates, without sensitive path data', () => {
  expect(faviconSource('https://github.com/a/b?token=secret#fragment')).toBe('https://github.com/favicon.ico')
  for (const url of ['http://github.com', 'https://127.0.0.1', 'https://localhost', 'https://router.local', 'https://a.internal', 'https://user:password@github.com', 'https://github.com:8080']) expect(faviconSource(url)).toBeUndefined()
})
