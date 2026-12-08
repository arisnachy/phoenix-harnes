import { describe, expect, it } from 'vitest'
import { CordisCatalogProjector, type CordisCatalogPolicy } from '../src/cordis-catalog.ts'
import type { SourceDeclarationModel } from '../src/model.ts'

const contract = 'packages/client/fixture/src/client/contract/sessions.ts'
const runtime = 'packages/client/fixture/src/client/runtime.ts'
const text = 'export interface Binding { readonly nested: PublicShape; }'
const policy: CordisCatalogPolicy = {
  linkedTypePages: {}, foundationTypeNames: new Set(), typeLinkExemptions: {},
  inheritedEvents: [], inheritedServices: [],
  clientTypeMirrors: { Binding: [contract, runtime] },
}

function render(face: 'host' | 'client', mirrorText: string, mirrorPath = runtime): string {
  const entry = (name: string, file: string, source: string): SourceDeclarationModel => ({
    name, face, package: '@phoenix-ai/fixture', kind: 'interface',
    location: { file, line: 1, column: 1 }, text: source,
  })
  return new CordisCatalogProjector({ face, packages: [], graph: { nodes: [], declarations: [] } }, [
    entry('Binding', contract, text), entry('Binding', mirrorPath, mirrorText),
    entry('PublicShape', runtime, 'export interface PublicShape { readonly id: string; }'),
    entry('PrivateState', runtime, 'export interface PrivateState { readonly hidden: string; }'),
  ], policy).renderRuntimeApi({
    events: [],
    services: [{ key: 'fixture', type: 'Fixture', abstract: false, doc: 'Fixture.', source: '',
      methods: [{ signature: 'binding(): Binding', jsDoc: '/** Get a binding. */' }] }],
  })
}

describe('Client runtime catalog type mirrors', () => {
  it('keeps an exact known mirror and its reachable type without publishing unused types', () => {
    const output = render('client', text)
    expect(output).toContain("name: 'Binding'")
    expect(output).toContain("name: 'PublicShape'")
    expect(output).not.toContain("name: 'PrivateState'")
  })

  it('rejects a drifted or unlisted mirror and leaves Host ambiguity unchanged', () => {
    expect(render('client', text.replace('PublicShape', 'PrivateState'))).not.toContain("name: 'Binding'")
    expect(render('client', text, 'packages/client/other/src/client/unlisted.ts')).not.toContain("name: 'Binding'")
    expect(render('host', text)).not.toContain("name: 'Binding'")
  })
})
