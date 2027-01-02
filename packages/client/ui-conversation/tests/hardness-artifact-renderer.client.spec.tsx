// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HardnessArtifactNodeView } from '../src/client/chat/HardnessArtifactNodeView.tsx'

function props(data: {
  readonly artifactId: string
  readonly mime: string
  readonly title: string
  readonly data: string | Readonly<Record<string, unknown>>
  readonly executable?: boolean
}) {
  return {
    node: {
      kind: 'hardness-artifact',
      key: 'artifact-key',
      id: data.artifactId,
      target: 'chat',
      anchorSeq: 1,
      location: { kind: 'unresolved' },
      visibility: 'visible',
      data: {
        ...data,
        callId: 'call-1',
        seq: 1,
        time: 1,
      },
    },
  } as ComponentProps<typeof HardnessArtifactNodeView>
}

describe('HARDNESS inline artifact renderer', () => {
  afterEach(() => { cleanup() })
  it('renders a phoenix_scene_map tool artifact as a real clickable atlas in the chat', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'phoenix-scene-map:map-isla-1',
      mime: 'application/vnd.phoenix.scene-map+json',
      title: 'Isla Bruma',
      data: {
        component: 'scene_map', version: 1,
        props: {
          id: 'isla-bruma', title: 'Isla Bruma', theme: 'fantasy',
          subtitle: 'Mundo narrativo ficticio',
          places: [
            { id: 'puerto', name: 'Puerto de la Niebla', x: 24, y: 66, kind: 'port', description: 'Puerto occidental' },
            { id: 'torre', name: 'Torre del Viento', x: 66, y: 28, kind: 'tower', description: 'Guardianes del viento' },
          ],
          routes: [{ from: 'puerto', to: 'torre', label: 'Sendero antiguo' }],
        },
      },
    })} />)
    expect(document.querySelector('[data-hardness-artifact="phoenix-scene-map:map-isla-1"]')).toBeTruthy()
    expect(document.querySelector('[data-phoenix-scene-map="isla-bruma"]')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Mapa ficticio interactivo Isla Bruma' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Explorar Torre del Viento' }))
    expect(screen.getByText('Guardianes del viento')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Exportar SVG' })).toBeTruthy()
    expect(screen.queryByText(/"component"/)).toBeNull()
  })

  it('opens a real large dialog instead of merely changing inline height', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'table-1',
      mime: 'application/json',
      title: 'Results',
      data: { columns: ['Name', 'Score'], rows: [['A', 10], ['B', 12]] },
    })} />)

    expect(screen.getByText(/Results/)).toBeTruthy()
    expect(screen.getByRole('table')).toBeTruthy()
    expect(document.querySelector('header')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Acciones del resultado' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ampliar' }))

    const dialog = screen.getByRole('dialog', { name: 'Vista ampliada: Results' })
    expect((dialog as HTMLDialogElement).open).toBe(true)
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.querySelector('table')).toBeTruthy()
    expect(document.querySelector('[data-artifact-height="expanded"]')).toBeTruthy()
    expect(screen.getAllByRole('table')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar vista ampliada' }))
    expect((dialog as HTMLDialogElement).open).toBe(false)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Acciones del resultado' })).toBeTruthy()
    expect(screen.getByRole('table')).toBeTruthy()
  })

  it('enlarges a donut visualization in the dialog and restores it on Escape/cancel', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'pie-1',
      mime: 'application/vnd.phoenix.visual+json',
      title: 'Gráfico de pastel de ejemplo',
      data: {
        visualType: 'chart', chartType: 'donut', xKey: 'label',
        series: [{ dataKey: 'value', label: 'Valor ficticio' }],
        data: [
          { label: 'Lun', value: 38 }, { label: 'Mar', value: 51 },
          { label: 'Mié', value: 47 }, { label: 'Jue', value: 65 },
        ],
      },
    })} />)
    expect(screen.getByRole('img', { name: 'donut chart' })).toBeTruthy()
    const trigger = screen.getByRole('button', { name: 'Acciones del resultado' })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ampliar' }))
    const dialog = screen.getByRole('dialog', { name: /Vista ampliada: Gráfico de pastel/i })
    expect(dialog.querySelector('[data-phoenix-chart-type="donut"]')).toBeTruthy()
    expect(dialog.querySelectorAll('[data-phoenix-visual-mark="donut-slice"]')).toHaveLength(4)
    expect(screen.getAllByRole('img', { name: 'donut chart' })).toHaveLength(1)
    fireEvent(dialog, new Event('cancel', { bubbles: true, cancelable: true }))
    expect((dialog as HTMLDialogElement).open).toBe(false)
    expect(document.activeElement).toBe(trigger)
    expect(screen.getByRole('img', { name: 'donut chart' })).toBeTruthy()
  })

  it('renders a Phoenix canvas inline with a bounded adaptive height', () => {
    const openCanvas = vi.fn(() => true)
    render(<HardnessArtifactNodeView
      {...props({
        artifactId: 'canvas-1',
        mime: 'application/vnd.phoenix.canvas+html',
        title: 'Floral dream',
        data: '<main style="height:760px"><canvas id="art"></canvas></main><script>document.body.dataset.ready="1"</script>',
        executable: true,
      })}
      openCanvas={openCanvas}
    />)

    const frame = screen.getByTitle('Floral dream') as HTMLIFrameElement
    expect(openCanvas).not.toHaveBeenCalled()
    expect(document.querySelector('[data-canvas-workspace-launcher]')).toBeNull()
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.getAttribute('srcdoc')).toContain('phoenix-artifact-height')

    fireEvent(window, new MessageEvent('message', {
      source: frame.contentWindow,
      data: { type: 'phoenix-artifact-height', height: 760 },
    }))
    expect(frame.style.height).toBe('600px')
    expect(frame.style.maxHeight).toBe('65dvh')
  })

  it('keeps interactive questionnaires in the Phoenix palette and preserves iframe sandboxing', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'medical-form-1',
      mime: 'application/vnd.phoenix.canvas+html',
      title: 'Formulario clínico de muestra',
      data: '<main style="background:#d6efd9"><form><label>Pregunta <input type="text"></label><button>Continuar</button></form></main>',
      executable: true,
    })} />)
    const frame = screen.getByTitle('Formulario clínico de muestra') as HTMLIFrameElement
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.getAttribute('srcdoc')).toContain('data-phoenix-form-theme="true"')
    expect(frame.getAttribute('srcdoc')).toContain('phoenix-artifact-theme')
    expect(frame.getAttribute('srcdoc')).toContain('--phoenix-ui-bg')
    expect(frame.getAttribute('srcdoc')).toContain('color-scheme:dark')
    expect(frame.getAttribute('srcdoc')).not.toContain('allow-same-origin')
    const bridge = vi.spyOn(frame.contentWindow!, 'postMessage')
    fireEvent.load(frame)
    expect(bridge).toHaveBeenCalledWith(expect.objectContaining({
      type: 'phoenix-artifact-theme',
      colors: expect.objectContaining({ text: expect.any(String), border: expect.any(String) }),
    }), '*')
  })

  it('preserves a complete authored mini-app palette while keeping the isolated form runtime', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'authored-mini-app',
      mime: 'application/vnd.phoenix.canvas+html',
      title: 'Exploración visual',
      data: '<html lang="es"><head><style>body{color:#eee;background:#241913}.result{background:#181211}</style>'
        + '</head><body class="experience"><main class="card"><input><output class="result">Valor</output></main></body></html>',
      executable: true,
    })} />)
    const frame = screen.getByTitle('Exploración visual') as HTMLIFrameElement
    const srcDoc = frame.getAttribute('srcdoc')
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(srcDoc).toContain('lang="es"')
    expect(srcDoc).toContain('class="experience"')
    expect(srcDoc).toContain('color:#eee;background:#241913')
    expect(srcDoc).not.toContain('data-phoenix-form-theme')
    expect(srcDoc).toContain('data-phoenix-palette-tokens')
    expect(srcDoc).toContain('phoenix-artifact-theme')
    expect(srcDoc).toContain('data-phoenix-form-error')
    expect(srcDoc).toContain("connect-src 'none'")
    expect(srcDoc).toContain('img-src data: blob:')
  })
  it('preserves professional website art direction, semantic form and strict offline sandbox', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'website-1',
      mime: 'application/vnd.phoenix.website+html',
      title: 'Coffee studio',
      data: '<html lang="es"><head><style>body{padding:0;color:#fefae0;background:#442b1e}</style></head>'
        + '<body class="coffee"><header>Roastery</header><main><form><label>Search <input></label></form></main></body></html>',
      executable: true,
    })} />)
    const frame = screen.getByTitle('Coffee studio') as HTMLIFrameElement
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    const srcDoc = frame.getAttribute('srcdoc')
    expect(srcDoc).toContain('lang="es"')
    expect(srcDoc).toContain('class="coffee"')
    expect(srcDoc).toContain('color:#fefae0;background:#442b1e')
    expect(srcDoc).not.toContain('data-phoenix-form-theme')
    expect(srcDoc).not.toContain('phoenix-artifact-theme')
    expect(srcDoc).toContain('img-src data: blob:')
    expect(srcDoc).toContain("connect-src 'none'")
  })
  it('does not theme a game scene as a form', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'game-scene-1',
      mime: 'application/vnd.phoenix.game+html',
      title: 'Game scene',
      data: '<canvas></canvas><form><input type="text"></form>',
      executable: true,
    })} />)
    const frame = screen.getByTitle('Game scene') as HTMLIFrameElement
    expect(frame.getAttribute('srcdoc')).not.toContain('data-phoenix-form-theme="true"')
  })

  it('shows MCP status rows from record-shaped visual data instead of blank cells', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'mcp-rows-1',
      mime: 'application/vnd.phoenix.visual+json',
      title: 'Estado de conectores MCP',
      data: {
        visualType: 'table',
        columns: ['Estado', 'Conectores', 'Cantidad'],
        rows: [
          { Estado: 'Conectado', Conectores: 'GitHub', Cantidad: 1 },
          { Estado: 'Requiere autorización', Conectores: 'Canva', Cantidad: 1 },
        ],
      },
    })} />)
    const rows = screen.getByRole('table').querySelectorAll('tbody tr')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.textContent).toContain('Conectado')
    expect(rows[0]?.textContent).toContain('GitHub')
    expect(rows[1]?.textContent).toContain('Canva')
    expect(document.querySelector('[data-phoenix-visual-qa="fail"]')).toBeNull()
  })

  it('refuses to present MCP status placeholder rows as a valid table', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'mcp-blank-1',
      mime: 'application/vnd.phoenix.visual+json',
      title: 'Estado de conectores MCP',
      data: { visualType: 'table', columns: ['Estado', 'Conectores', 'Cantidad'],
        rows: [{}, {}, {}] },
    })} />)
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByText(/La tabla no contiene datos verificables/)).toBeTruthy()
    expect(document.querySelector('[data-phoenix-visual-qa="fail"]')).toBeTruthy()
  })

  it('renders the Phoenix rich visual contract instead of raw JSON', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'visual-1',
      mime: 'application/vnd.phoenix.visual+json',
      title: 'Service overview',
      data: {
        visualType: 'metrics',
        metrics: [
          { label: 'Availability', value: '99.98%', delta: 0.12 },
          { label: 'Latency', value: '182 ms', delta: -14 },
        ],
      },
    })} />)

    expect(document.querySelector('[data-phoenix-visual-kind="metrics"]')).toBeTruthy()
    expect(screen.getByText('Availability')).toBeTruthy()
    expect(screen.getByText('99.98%')).toBeTruthy()
    expect(screen.queryByText(/"visualType"/)).toBeNull()
  })

  it('renders Binance candlesticks from nested market data instead of raw JSON', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'btc-candles-1',
      mime: 'application/vnd.phoenix.visual+json',
      title: 'BTC/USDT · Velas de 1 hora',
      data: {
        visualType: 'chart',
        chartType: 'candlestick',
        data: {
          symbol: 'BTCUSDT',
          interval: '1h',
          candles: [
            { time: 1790488800000, open: 84478.06, high: 84636.91, low: 84478.06, close: 84511.69 },
            { time: 1790492400000, open: 84511.69, high: 84720.12, low: 84392.4, close: 84680.55 },
          ],
        },
      },
    })} />)

    expect(document.querySelector('[data-phoenix-chart-type="candlestick"]')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'candlestick chart' })).toBeTruthy()
    expect(screen.queryByText(/"visualType"/)).toBeNull()
    expect(screen.queryByText(/"candles"/)).toBeNull()
  })

  it('renders a simple fictional line chart successfully on the first pass', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'synthetic-line-1',
      mime: 'application/vnd.phoenix.visual+json',
      title: 'Tendencia ficticia',
      data: {
        visualType: 'chart',
        chartType: 'line',
        description: 'Datos ficticios · ejemplo demostrativo, no mediciones reales',
        xKey: 'label',
        series: [{ dataKey: 'value', label: 'Valor ficticio' }],
        data: [
          { label: 'Lun', value: 38 },
          { label: 'Mar', value: 51 },
          { label: 'Mié', value: 47 },
          { label: 'Jue', value: 65 },
        ],
      },
    })} />)
    expect(screen.getByRole('img',{ name:'line chart' })).toBeTruthy()
    expect(document.querySelectorAll('[data-phoenix-visual-mark="line-point"]')).toHaveLength(4)
    expect(document.querySelector('[data-phoenix-visual-qa="fail"]')).toBeNull()
    expect(screen.getByText(/Datos ficticios/)).toBeTruthy()
  })

  it('blocks malformed charts instead of exposing raw visualization JSON', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'broken-candles-1',
      mime: 'application/vnd.phoenix.visual+json',
      title: 'Broken candles',
      data: {
        visualType: 'chart',
        chartType: 'candlestick',
        candles: [
          { time: 1790488800000, open: 100, high: 90, low: 80, close: 95 },
        ],
      },
    })} />)

    expect(document.querySelector('[data-phoenix-visual-qa="fail"]')).toBeTruthy()
    expect(screen.getByText(/No se pudo representar esta gráfica/)).toBeTruthy()
    expect(screen.queryByText(/"chartType"/)).toBeNull()
    expect(screen.queryByText(/"candles"/)).toBeNull()
  })

  it('renders sports scoreboards as a dedicated rich visual instead of raw JSON', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'sports-1',
      mime: 'application/vnd.phoenix.visual+json',
      title: 'NBA scores',
      data: {
        visualType: 'sports',
        title: 'NBA · Tonight',
        games: [
          {
            league: 'NBA',
            status: 'Final',
            away: { name: 'Boston Celtics', abbreviation: 'BOS', score: 108, record: '52-18' },
            home: { name: 'New York Knicks', abbreviation: 'NYK', score: 104, record: '47-23' },
          },
        ],
      },
    })} />)

    expect(document.querySelector('[data-phoenix-visual-kind="sports"]')).toBeTruthy()
    expect(screen.getByText('Boston Celtics')).toBeTruthy()
    expect(screen.getByText('New York Knicks')).toBeTruthy()
    expect(screen.getByText('108')).toBeTruthy()
    expect(screen.getByText('104')).toBeTruthy()
    expect(screen.queryByText(/"visualType"/)).toBeNull()
  })

  it('renders sports standings with team identity and ranking columns', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'standings-1',
      mime: 'application/vnd.phoenix.visual+json',
      title: 'Conference standings',
      data: {
        visualType: 'standings',
        standings: [
          { rank: 1, team: { name: 'Boston Celtics', abbreviation: 'BOS' }, record: '52-18', pct: '.743', gb: '—', streak: 'W3' },
          { rank: 2, team: { name: 'New York Knicks', abbreviation: 'NYK' }, record: '47-23', pct: '.671', gb: '5.0', streak: 'W1' },
        ],
      },
    })} />)

    expect(document.querySelector('[data-phoenix-visual-kind="standings"]')).toBeTruthy()
    expect(screen.getByRole('table')).toBeTruthy()
    expect(screen.getByText('Conference standings')).toBeTruthy()
    expect(screen.getByText('52-18')).toBeTruthy()
    expect(screen.queryByText(/"standings"/)).toBeNull()
  })

  it('upgrades legacy chart artifacts to the multi-series visual renderer', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'visual-chart-1',
      mime: 'application/vnd.hardness.chart+json',
      title: 'Clinical trend',
      data: {
        chartType: 'line',
        xKey: 'month',
        series: [
          { dataKey: 'screened', label: 'Screened' },
          { dataKey: 'linked', label: 'Linked' },
        ],
        data: [
          { month: 'Jan', screened: 42, linked: 31 },
          { month: 'Feb', screened: 58, linked: 45 },
          { month: 'Mar', screened: 63, linked: 54 },
        ],
      },
    })} />)

    expect(document.querySelector('[data-phoenix-visual-kind="chart"]')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'line chart' })).toBeTruthy()
    expect(screen.getByText('Screened')).toBeTruthy()
    expect(screen.getByText('Linked')).toBeTruthy()
  })

  it('renders JSON-encoded chart specs instead of dumping the JSON text', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'json-chart-1',
      mime: 'text/plain',
      title: 'chart.json',
      data: JSON.stringify({
        chartType: 'bar',
        xKey: 'day',
        series: [{ dataKey: 'sales', label: 'Sales' }],
        data: [{ day: 'Mon', sales: 18 }, { day: 'Tue', sales: 22 }],
      }),
    })} />)

    expect(document.querySelector('[data-phoenix-visual-kind="chart"]')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'bar chart' })).toBeTruthy()
    expect(screen.queryByText(/"chartType"/)).toBeNull()
  })

  it('uses a zero-based readable scale and centers category labels below their actual bars', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'scientific-bars', mime: 'application/vnd.phoenix.visual+json', title: 'Time',
      data: { visualType: 'chart', chartType: 'bar', xKey: 'month', series: [{ dataKey: 'seconds', label: 'Time (s)' }],
        data: [{ month: 'Ene', seconds: 12 }, { month: 'Feb', seconds: 9 }, { month: 'Mar', seconds: 5 }] },
    })}/>)
    const chart = screen.getByRole('img', { name: 'bar chart' })
    const ticks = [...chart.querySelectorAll('text')].map(t => t.textContent)
    expect(ticks).toContain('0')
    expect(ticks).not.toContain('-0.96')
    const bars = [...chart.querySelectorAll('[data-phoenix-visual-mark="bar"]')]
    for (const [i, label] of ['Ene', 'Feb', 'Mar'].entries()) {
      const text = [...chart.querySelectorAll('text')].find(t => t.textContent === label)!
      const bar = bars[i]!
      const center = Number(bar.getAttribute('x')) + Number(bar.getAttribute('width')) / 2
      expect(Math.abs(Number(text.getAttribute('x')) - center)).toBeLessThanOrEqual(1)
    }
  })
  it('prints legible measured bar values and keeps full category labels in scientific charts', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'scientific-value-labels', mime: 'application/vnd.phoenix.visual+json', title: 'Measurements',
      data: { visualType: 'chart', chartType: 'bar', xKey: 'label', series: [{ dataKey: 'value', label: 'Measured concentration' }],
        data: [{ label: 'Long descriptive category', value: 0.0001 }, { label: 'Reference', value: 0.0002 }] },
    })}/>)
    const chart = screen.getByRole('img', { name: 'bar chart' })
    const labels = [...chart.querySelectorAll('[data-phoenix-value-label]')]
    expect(labels).toHaveLength(2)
    expect(labels.map(label => label.textContent)).toEqual(['0.0001', '0.0002'])
    expect(chart.querySelector('[data-phoenix-category-label]')?.textContent).toContain('Long descriptive category')
    const bars = [...chart.querySelectorAll('[data-phoenix-visual-mark="bar"]')]
    expect(Number(bars[0]?.getAttribute('width'))).toBeGreaterThan(50)
  })
  it('adapts common labels/values JSON into the Phoenix chart renderer', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'json-chart-2',
      mime: 'application/json',
      title: 'weekly-sales.json',
      data: JSON.stringify({
        labels: ['Lun', 'Mar', 'Mié'],
        values: [18, 22, 15],
        seriesName: 'Ventas',
      }),
    })} />)

    expect(document.querySelector('[data-phoenix-visual-kind="chart"]')).toBeTruthy()
    expect(screen.getByText('Ventas')).toBeTruthy()
    expect(screen.queryByText(/"labels"/)).toBeNull()
  })

  it('runs HTML scripts by default so generated mini-app controls stay interactive', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'app-1',
      mime: 'text/html',
      title: 'Mini calculator',
      data: '<button id="go">Calculate</button><script>document.getElementById("go").onclick=()=>document.body.dataset.clicked="1"</script>',
    })} />)

    const frame = screen.getByTitle('Mini calculator')
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.getAttribute('srcdoc')).toContain("connect-src 'none'")
    expect(screen.queryByRole('button', { name: /sandboxed interaction/i })).toBeNull()
  })

  it('loads external imagery in passive HTML with all author scripts disabled', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'passive-landing', mime: 'text/html', title: 'Creative agency',
      data: '<main><h1>Ideas claras</h1><img src="https://images.example.test/hero.webp" alt="Estudio"></main>',
    })} />)
    const frame = screen.getByTitle('Creative agency')
    expect(frame.getAttribute('sandbox')).toBe('allow-same-origin')
    expect(frame.getAttribute('srcdoc')).toContain('img-src data: blob: https: http:')
    expect(frame.getAttribute('srcdoc')).toContain("connect-src 'none'")
    expect(screen.queryByRole('button', { name: 'Cargar imágenes externas' })).toBeNull()
  })

  it('offers a deliberate external-image opt-in without allowing script network access', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'hero-page', mime: 'text/html', title: 'Landing page',
      data: '<img src="https://images.example.test/hero.webp" alt="Hero"><script>document.body.dataset.live="1"</script>',
    })} />)
    const frame = screen.getByTitle('Landing page')
    expect(frame.getAttribute('srcdoc')).toContain('img-src data: blob:')
    expect(frame.getAttribute('srcdoc')).not.toContain('img-src data: blob: https: http:')
    const enable = screen.getByRole('button', { name: 'Cargar imágenes externas' })
    expect(enable.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(enable)
    expect(frame.getAttribute('srcdoc')).toContain('img-src data: blob: https: http:')
    expect(frame.getAttribute('srcdoc')).toContain("connect-src 'none'")
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    const disable = screen.getByRole('button', { name: 'Bloquear imágenes externas' })
    fireEvent.click(disable)
    expect(frame.getAttribute('srcdoc')).not.toContain('img-src data: blob: https: http:')
  })

  it('does not reuse outbound-image consent after executable HTML content changes', () => {
    const first = props({
      artifactId: 'changing-page', mime: 'text/html', title: 'Changing preview',
      data: '<img src="https://first.example.test/a.jpg"><script>document.body.dataset.ready="1"</script>',
    })
    const view = render(<HardnessArtifactNodeView {...first} />)
    fireEvent.click(screen.getByRole('button', { name: 'Cargar imágenes externas' }))
    const frame = screen.getByTitle('Changing preview')
    expect(frame.getAttribute('srcdoc')).toContain('img-src data: blob: https: http:')
    view.rerender(<HardnessArtifactNodeView {...props({
      artifactId: 'changing-page', mime: 'text/html', title: 'Changing preview',
      data: '<img src="https://second.example.test/b.jpg"><script>document.body.dataset.ready="2"</script>',
    })} />)
    expect(frame.getAttribute('srcdoc')).not.toContain('img-src data: blob: https: http:')
    expect(screen.getByRole('button', { name: 'Cargar imágenes externas' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('displays image files packed alongside an HTML entry within its isolated iframe', () => {
    const raster = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4//8/AwAI/AL+e6I6JwAAAABJRU5ErkJggg=='
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'mini-app-images', mime: 'application/vnd.hardness.app+json', title: 'Portfolio',
      data: { entry: 'web/index.html', files: {
        'web/index.html': '<img src="./images/logo.png" alt="Logo"><h1>Portfolio</h1>',
        'web/images/logo.png': raster,
      } },
    })} />)
    const frame = screen.getByTitle('Portfolio')
    expect(frame.getAttribute('srcdoc')).toContain('src="data:image/png;base64,')
    expect(frame.getAttribute('srcdoc')).toContain("connect-src 'none'")
  })

  it('explains blocked remote Chart.js dependencies instead of silently showing an empty canvas', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'external-chart-1', mime: 'text/html', title: 'grafica.html',
      data: '<h1>Gráfica ficticia</h1><canvas id="chart"></canvas>'
        + '<script src="https://cdn.jsdelivr.net/npm/chart.js"></script>'
        + '<script>new Chart(document.getElementById("chart"),{});</script>',
    })} />)
    const frame = screen.getByTitle('grafica.html') as HTMLIFrameElement
    expect(frame.getAttribute('srcdoc')).toContain('biblioteca externa bloqueada')
    expect(frame.getAttribute('srcdoc')).toContain('phoenix_visualize')
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.getAttribute('srcdoc')).toContain("connect-src 'none'")
  })

  it('does not warn for fully self-contained HTML charts', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'inline-chart-1', mime: 'text/html', title: 'grafica-autonoma.html',
      data: '<h1>Gráfica ficticia</h1><canvas id="chart"></canvas><script>document.body.dataset.ok="1"</script>',
    })} />)
    const frame = screen.getByTitle('grafica-autonoma.html') as HTMLIFrameElement
    expect(frame.getAttribute('srcdoc')).not.toContain('biblioteca externa bloqueada')
  })

  it('preserves an explicit static HTML opt-out with scripts disabled', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'app-static',
      mime: 'text/html',
      title: 'Static report',
      data: '<button>Decorative only</button><script>document.body.dataset.clicked="1"</script>',
      executable: false,
    })} />)

    const frame = screen.getByTitle('Static report')
    expect(frame.getAttribute('sandbox')).toBe('allow-same-origin')
  })

  it('renders a live web page inside the same artifact viewer when Phoenix emits a page preview', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'page-1',
      mime: 'application/vnd.phoenix.web-preview+json',
      title: 'Phoenix page preview',
      data: { url: 'https://example.test/app', title: 'Example app' },
    })} />)

    const frame = screen.getByTitle('Example app')
    expect(frame.getAttribute('src')).toBe('https://example.test/app')
    expect(frame.getAttribute('sandbox')).toContain('allow-scripts')
    expect(frame.getAttribute('sandbox')).toContain('allow-forms')
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(screen.getByRole('link', { name: 'Open page' }).getAttribute('href')).toBe('https://example.test/app')
  })

  it('renders HTML with a compact viewer toolbar and without redundant preview chrome', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'app-2',
      mime: 'text/html',
      title: 'Canvas demo',
      data: '<h1>Ready</h1>',
    })} />)

    expect(screen.getByText('Canvas demo')).toBeTruthy()
    expect(screen.queryByText(/^HTML$/i)).toBeNull()
    expect(screen.queryByText(/Preview ready|Loading preview/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /Reload preview/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Copy/i })).toBeNull()
    expect(screen.getByRole('button', { name: 'Descargar HTML' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Código HTML' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Acciones del resultado' })).toBeNull()
  })

  it('caps long HTML previews and preserves the same iframe across viewer modes', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'app-tall',
      mime: 'text/html',
      title: 'Tall report',
      data: '<main style="height:980px">Report</main>',
    })} />)

    const frame = screen.getByTitle('Tall report') as HTMLIFrameElement
    fireEvent(window, new MessageEvent('message', {
      source: frame.contentWindow,
      data: { type: 'phoenix-artifact-height', height: 980 },
    }))

    expect(frame.style.height).toBe('600px')
    expect(frame.style.maxHeight).toBe('65dvh')
    fireEvent.click(screen.getByRole('button', { name: 'Ampliar HTML' }))
    expect(frame.style.height).toBe('900px')
    expect(frame.style.maxHeight).toBe('85dvh')
    fireEvent.click(screen.getByRole('button', { name: 'Plegar HTML' }))
    expect(frame.parentElement?.hidden).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar HTML' }))
    expect(frame.parentElement?.hidden).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Código HTML' }))
    expect(screen.getByLabelText('Código fuente HTML').textContent).toContain('Report')
    expect(frame.parentElement?.hidden).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Vista visual' }))
    expect(screen.getByTitle('Tall report')).toBe(frame)
    fireEvent.click(screen.getByRole('button', { name: 'Vista compacta' }))
    expect(frame.style.height).toBe('600px')
  })

  it('renders a Codex image attachment through the session image slot', () => {
    const attachment = {
      attachmentId: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      mediaType: 'image/png', bytes: 4, width: 1, height: 1, name: 'generated.png',
    }
    const renderMessageImages = vi.fn(() => <div data-testid="artifact-images" />)
    render(<HardnessArtifactNodeView
      {...props({
        artifactId: 'image-1',
        mime: 'image/png',
        title: 'HARDNESS result',
        data: { provider: 'codex', model: 'codex-built-in-image-gen', attachment },
      })}
      renderMessageImages={renderMessageImages}
    />)

    expect(screen.getByTestId('artifact-images')).toBeTruthy()
    expect(screen.queryByText(/"provider": "codex"/)).toBeNull()
    expect(renderMessageImages).toHaveBeenCalledWith({ images: [{ attachment }], align: 'start' })
  })

  it('normalizes complete HTML documents before placing them in srcDoc', () => {
    render(<HardnessArtifactNodeView {...props({
      artifactId: 'app-3',
      mime: 'text/html',
      title: 'Complete document',
      data: '<!doctype html><html><head><style>body{color:red}</style></head><body><h1>Ready</h1></body></html>',
    })} />)

    const frame = screen.getByTitle('Complete document')
    const srcDoc = frame.getAttribute('srcdoc') ?? ''
    expect(srcDoc).not.toMatch(/<body>\s*<!doctype/i)
    expect(srcDoc).toContain('<h1>Ready</h1>')
    expect(srcDoc).toContain('body{color:red}')
    expect(srcDoc).toContain("font-src data:; style-src 'unsafe-inline';")
    expect(srcDoc).not.toContain('font-src data: style-src')
    expect(srcDoc).toContain('min-height:0')
  })
})
