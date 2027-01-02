// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SmartFormWorkspace } from '../src/client/chat/SmartFormSurface.tsx'
import { starterForms } from '../src/client/chat/SmartFormLibrary.ts'

afterEach(()=>{cleanup();localStorage.clear()})

function starterImc() {
  const spec=starterForms[0]
  if(spec===undefined)throw Error('Missing IMC starter')
  return spec
}

describe('native smart form interaction',()=>{
  it('calculates in place, saves the definition and archives an explicitly consented result',()=>{
    render(<SmartFormWorkspace initial={starterImc()}/>)
    fireEvent.change(screen.getByLabelText(/Peso/),{ target:{ value:'72' } })
    fireEvent.change(screen.getByLabelText(/Estatura/),{ target:{ value:'180' } })
    expect(screen.getByText(/22\.2/)).not.toBeNull()
    expect(screen.getByRole('button',{ name:/Guardar resultado/ }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button',{ name:/Guardar plantilla/ }))
    expect(screen.getByRole('status').textContent).toContain('revisión 1')
    fireEvent.click(screen.getByRole('checkbox',{ name:/Autorizo guardar/ }))
    fireEvent.click(screen.getByRole('button',{ name:/Guardar resultado/ }))
    expect(screen.getByRole('status').textContent).toContain('Historial')
    fireEvent.click(screen.getByRole('button',{ name:/Resultados \(1\)/ }))
    expect(screen.getByText(/IMC:/)).not.toBeNull()
  })
  it('clearing one required answer removes only that answer and prevents saving stale results',()=>{
    render(<SmartFormWorkspace initial={starterImc()}/>)
    const weight=screen.getByLabelText(/Peso/)
    const height=screen.getByLabelText(/Estatura/)
    if(!(weight instanceof HTMLInputElement)||!(height instanceof HTMLInputElement))throw Error('Expected numeric inputs')
    fireEvent.change(weight,{ target:{ value:'72' } })
    fireEvent.change(height,{ target:{ value:'180' } })
    expect(screen.getByText(/22\.2/)).not.toBeNull()
    fireEvent.change(weight,{ target:{ value:'' } })
    expect(weight.value).toBe('')
    expect(height.value).toBe('180')
    expect(screen.queryByRole('button',{ name:/Guardar resultado/ })).toBeNull()
    fireEvent.change(weight,{ target:{ value:'72' } })
    expect(screen.getByText(/22\.2/)).not.toBeNull()
  })
  it('sends a user-triggered analysis as draft, never on every keystroke',()=>{
    const onAction=vi.fn()
    render(<SmartFormWorkspace initial={starterImc()} onAction={onAction}/>)
    fireEvent.change(screen.getByLabelText(/Peso/),{ target:{ value:'80' } })
    fireEvent.change(screen.getByLabelText(/Estatura/),{ target:{ value:'180' } })
    expect(onAction).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button',{ name:/Analizar con Kira/ }))
    expect(onAction).toHaveBeenCalledTimes(1)
    expect(onAction.mock.calls[0]?.[1]).toBe('draft')
    expect(onAction.mock.calls[0]?.[0]).toContain('calculadora_imc')
  })
  it('offers a dedicated protocol-first assessment creation action',()=>{
    const onAction=vi.fn()
    render(<SmartFormWorkspace onAction={onAction}/>)
    fireEvent.click(screen.getByRole('button',{ name:'Crear evaluación o escala' }))
    expect(onAction).toHaveBeenCalledTimes(1)
    expect(onAction.mock.calls[0]?.[1]).toBe('draft')
    expect(onAction.mock.calls[0]?.[0]).toContain('component scale_form')
    expect(onAction.mock.calls[0]?.[0]).toContain('administration')
    expect(onAction.mock.calls[0]?.[0]).toContain('no inventes')
  })
  it('opens the searchable built-in library without server calls',()=>{
    render(<SmartFormWorkspace/>)
    expect(screen.getByText('Calculadora científica')).not.toBeNull()
    fireEvent.change(screen.getByRole('searchbox',{ name:/Buscar formularios/ }),{ target:{ value:'Obstetricia' } })
    expect(screen.getByText('Edad gestacional desde FUM')).not.toBeNull()
    expect(screen.queryByText('Calculadora científica')).toBeNull()
    fireEvent.click(screen.getByRole('button',{ name:'Abrir' }))
    expect(screen.getByText(/Primer día de la última menstruación/)).not.toBeNull()
  })
})
