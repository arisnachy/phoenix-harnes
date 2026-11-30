// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { FRIENDS, FRIEND_GESTURES, friendFor, friendState, finixNameKey, finixFriendName, readTeamAvatarStyle, setTeamAvatarStyle } from '../src/client/FinixFriends.tsx'

describe('Finix Friends visual mode', () => {
  it('offers forty distinct bounded gesture selections', () => {
    expect(FRIEND_GESTURES).toHaveLength(40)
    expect(new Set(FRIEND_GESTURES.map(([id]) => id)).size).toBe(40)
  })
  it('resolves accents and case for real named members', () => {
    expect(finixNameKey('LULÚ')).toBe('lulu')
    expect(finixFriendName('Lulú')?.id).toBe('lulu')
    expect(finixFriendName('TIMO')?.name).toBe('Timo')
    expect(finixFriendName('unknown')).toBeUndefined()
  })
  it('keeps six unique character identities with three males and three females', () => {
    expect(FRIENDS.map(f => f.name)).toEqual(['Finix','Lulú','Timo','Nubi','Milo','Pipa'])
    expect(new Set(FRIENDS.map(f => f.id)).size).toBe(6)
    expect(FRIENDS.filter(f => f.sex === '♂')).toHaveLength(3)
    expect(FRIENDS.filter(f => f.sex === '♀')).toHaveLength(3)
  })
  it('maps existing avatar roles without changing runtime identity', () => {
    expect(['kira','aurora','atlas','nova','prisma','argo'].map(friendFor)).toEqual(FRIENDS.map(f => f.id))
  })
  it('only expresses activity supported by observed events', () => {
    expect(friendState({running:false,pending:false,phase:'idle'})).toBe('idle')
    expect(friendState({running:true,pending:false,phase:'idle'})).toBe('idle')
    expect(friendState({running:true,pending:false,phase:'verifying'})).toBe('inspect')
    expect(friendState({running:true,pending:false,phase:'preparing'})).toBe('think')
    expect(friendState({running:true,pending:false,phase:'running-tools'})).toBe('work')
    expect(friendState({running:true,pending:true,phase:'running-tools'})).toBe('listen')
    expect(friendState({running:true,pending:false,phase:'running-tools',emotion:'happy'})).toBe('success')
    expect(friendState({running:false,pending:false,phase:'idle',emotion:'happy'})).toBe('idle')
    expect(friendState({running:false,pending:false,phase:'idle',emotion:'concerned'})).toBe('idle')
  })
})


describe('persistent team selection', () => {
  it('keeps the last selected team in future conversations and permits changing it', () => {
    const key = 'phoenix.team.avatar-style.default.v1'
    const previous = window.localStorage.getItem(key)
    const legacyKey = 'phoenix.team.avatar-style.v2:team-persistence-old'
    const previousLegacy = window.localStorage.getItem(legacyKey)
    try {
      window.localStorage.removeItem(key)
      window.localStorage.setItem(legacyKey, 'finix')
      expect(readTeamAvatarStyle('team-persistence-old')).toBe('finix')
      setTeamAvatarStyle('comic')
      expect(readTeamAvatarStyle('team-persistence-new')).toBe('comic')
      expect(readTeamAvatarStyle('team-persistence-old')).toBe('comic')
      expect(window.localStorage.getItem(key)).toBe('comic')
      setTeamAvatarStyle('aurora')
      expect(readTeamAvatarStyle('another-future-chat')).toBe('aurora')
      expect(readTeamAvatarStyle('team-persistence-old')).toBe('aurora')
      expect(window.localStorage.getItem(key)).toBe('aurora')
      setTeamAvatarStyle('kira')
      expect(readTeamAvatarStyle('another-future-chat')).toBe('kira')
    } finally {
      if (previous === null) window.localStorage.removeItem(key)
      else window.localStorage.setItem(key, previous)
      if (previousLegacy === null) window.localStorage.removeItem(legacyKey)
      else window.localStorage.setItem(legacyKey, previousLegacy)
    }
  })
})
