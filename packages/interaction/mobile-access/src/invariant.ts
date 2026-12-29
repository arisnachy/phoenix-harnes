/**
 * Package-owned invariant companion for `@phoenix-ai/dsh-mobile-access`.
 * @module @phoenix-ai/dsh-mobile-access/invariant
 */
import type { Context } from '@phoenix-ai/cordis'
import type { InvariantInstaller } from '@phoenix-ai/dsh-invariants'

const PACKAGE_NAME = '@phoenix-ai/dsh-mobile-access'

/** Cordis companion plugin name. */
export const name = 'mobile-access-invariant'
/** Required registry for package-owned invariants. */
export const inject = ['invariants']

/**
 * No runtime invariant: no separately observable durable event; pairing, scope, replay, private address and
 * signature checks are enforced at the gateway's mutation boundary, before session access.
 * Protocol and gateway tests exercise those checks directly; the standalone companion owns no
 * session events and does not start a second gateway or import its live state.
 */
const install: InvariantInstaller = () => {}

/**
 * Register the package-owned invariant companion.
 * @param ctx - Cordis context carrying the invariant registry.
 * @returns installed registration disposer.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
