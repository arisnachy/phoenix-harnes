// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { drawWebGLScene } from '../src/client/chat/scene3d-webgl.ts'

function renderer() {
  const gl = {
    createShader: vi.fn(() => ({})), shaderSource: vi.fn(), compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true), deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({})), createBuffer: vi.fn(() => ({})),
    attachShader: vi.fn(), linkProgram: vi.fn(), getProgramParameter: vi.fn(() => true),
    getAttribLocation: vi.fn(() => -1), getUniformLocation: vi.fn(() => null),
    viewport: vi.fn(), clearColor: vi.fn(), clearDepth: vi.fn(), enable: vi.fn(),
    depthFunc: vi.fn(), blendFunc: vi.fn(), disable: vi.fn(), clear: vi.fn(),
    useProgram: vi.fn(), bindBuffer: vi.fn(), bufferData: vi.fn<(target: number, data: Float32Array, usage: number) => void>(),
    uniformMatrix4fv: vi.fn(), uniform3f: vi.fn(), uniform2f: vi.fn(), uniform1f: vi.fn(), drawArrays: vi.fn(),
    TRIANGLES: 4,
  }
  const canvas = document.createElement('canvas')
  vi.spyOn(canvas, 'getContext').mockReturnValue(gl as unknown as WebGL2RenderingContext)
  return { gl, canvas }
}

const bounds = { center: [0, 0, 0] as const, radius: 1 }
const face = {
  vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]] as const,
  color: '#ff8000', alpha: 1,
  material: { roughness: .5, metallic: .25, emissive: '#00ff00' },
}

describe('native scene drawing', () => {
  it('uploads position, valid normals, color and material for all triangle vertices', () => {
    const { gl, canvas } = renderer()
    const smoothNormals = [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const
    expect(drawWebGLScene(canvas, [{ ...face, smoothNormals }], bounds, '#0080ff', 0, 0, 1, [0, 0])).toBe(true)
    const data = gl.bufferData.mock.calls[0]?.[1]
    expect(data?.length).toBe(48)
    expect(Array.from(data?.slice(0, 16) ?? [])).toEqual([
      0, 0, 0, 1, 0, 0, 1, Math.fround(128 / 255), 0, 1, .5, .25, 0, 0, 1, 0,
    ])
    expect(gl.clearColor).toHaveBeenCalledWith(0, 128 / 255, 1, 1)
    expect(gl.drawArrays).toHaveBeenCalledWith(gl.TRIANGLES, 0, 3)
  })

  it('uses one face normal for a triangle when the smooth normal list has a hole', () => {
    const { gl, canvas } = renderer()
    const smoothNormals = new Array<readonly [number, number, number]>(3)
    smoothNormals[0] = [1, 0, 0]
    smoothNormals[2] = [0, 1, 0]
    expect(drawWebGLScene(canvas, [{ ...face, smoothNormals }], bounds, '#0080ff', 0, 0, 1, [0, 0])).toBe(true)
    const data = gl.bufferData.mock.calls[0]?.[1]
    expect(Array.from(data?.slice(3, 6) ?? [])).toEqual([0, 0, 1])
    expect(Array.from(data?.slice(19, 22) ?? [])).toEqual([0, 0, 1])
    expect(Array.from(data?.slice(35, 38) ?? [])).toEqual([0, 0, 1])
    expect(gl.drawArrays).toHaveBeenCalledWith(gl.TRIANGLES, 0, 3)
  })

  it('returns false when WebGL is unavailable so Canvas2D can take over', () => {
    const canvas = document.createElement('canvas')
    vi.spyOn(canvas, 'getContext').mockReturnValue(null)
    expect(drawWebGLScene(canvas, [face], bounds, '#ffffff', 0, 0, 1, [0, 0])).toBe(false)
  })
})
