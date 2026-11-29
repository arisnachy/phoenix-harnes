import { describe, expect, it } from 'vitest'
import { FRIENDS, FRIEND_GESTURES, friendFor, friendState, finixNameKey, finixFriendName } from '../src/client/FinixFriends.tsx'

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
