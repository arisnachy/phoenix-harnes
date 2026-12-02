// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { VisualDeliveryBoundary, useVisualDeliveryReceipt } from '../src/client/chat/VisualDeliveryBoundary.tsx'
import { parseVisualIntelligence } from '../src/client/chat/VisualIntelligenceContract.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('visual delivery browser evidence', () => {
  it('preserves the validated original rows when the advanced surface throws', () => {
    const spec = parseVisualIntelligence({
      component: 'visual_intelligence', version: 1,
      props: { id: 'test_table', title: 'Servicios', view: 'table',
        columns: ['Servicio', 'Pacientes'], rows: [['Medicina', 12], ['Pediatría', 8]] },
    })
    if (!spec) throw new Error('Invalid fixture')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    function Broken(): never { throw new Error('render failed') }
    const result = render(<VisualDeliveryBoundary spec={spec}><Broken /></VisualDeliveryBoundary>)
    expect(result.container.querySelector('[data-phoenix-visual-status="fallback"]')).not.toBeNull()
    expect(screen.getByRole('table')).toBeTruthy()
    expect(screen.getByText('12')).toBeTruthy()
    expect(screen.getByText('8')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Buscar en los datos' }), { target: { value: 'Pediatría' } })
    expect(screen.queryByText('Medicina')).toBeNull()
    expect(screen.getByText('8')).toBeTruthy()
  })

  it('records a mounted node without inventing viewport or functional verification', () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    function Probe() {
      const ref = useVisualDeliveryReceipt('fixture')
      return <dialog ref={ref} open>Panel</dialog>
    }
    const result = render(<Probe />)
    expect(result.container.querySelector('dialog')?.dataset.phoenixVisualStatus).toBe('mounted')
  })
})
