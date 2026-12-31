import { describe, expect, it } from 'vitest'
import { naturalCreationSkill } from '../src/natural-intent.js'

describe('natural requests for playable game creation', () => {
  it.each([
    'haz un juego tipo Double Dragon de un nivel',
    'hazme un juego de carreras',
    'crea un videojuego de estrategia',
    'quiero un juego tipo Metal Slug',
    'un juego tipo Contra',
    '¿Puedes hacerme un juego de exploración?',
    '¿Me puedes crear un juego de lucha?',
    'quiero que hagas un juego de dinosaurios',
    'me gustaría que hicieras un juego de ciencia ficción',
    'haz un juego de carreras ' + 'con muchos detalles '.repeat(300),
    'make a game about space',
    'build a video game like Tetris',
  ])('selects Game Studio for %s', (request) => {
    expect(naturalCreationSkill(request)).toBe('game-development')
  })

  it.each([
    'como se hace un videojuego',
    'que es un juego de rol',
    'no quiero que hagas un juego',
    'do not create a game',
    'revisa el juego que hice',
    'escribe un libro sobre videojuegos',
    '¿Puedes explicarme cómo hacer un juego?',
    '¿Un juego tipo Contra es dificil de desarrollar?',
  ])('leaves unrelated requests alone: %s', (request) => {
    expect(naturalCreationSkill(request)).toBeUndefined()
  })
})

describe('natural requests for a real Blender Studio 3D model', () => {
  it.each([
    'Crea un modelo 3D de Mario que pueda girar y acercar',
    'Haz un modelo 3D de Mario',
    'Necesito un personaje 3D editable con rig',
    'Make a detailed 3D character with reusable mesh',
    'Dame una figura tridimensional de un personaje para Blender',
  ])('loads Blender Studio instructions for %s', (request) => {
    expect(naturalCreationSkill(request)).toBe('blender-studio')
  })

  it.each([
    'Cómo se crea un modelo 3D',
    'crea una imagen de Mario',
    'crea un personaje 3D low-poly',
    'no quiero que crees un modelo 3D',
  ])('does not invoke Blender Studio for %s', (request) => {
    expect(naturalCreationSkill(request)).toBeUndefined()
  })

  it('preserves Game Studio priority for games even when they are 3D', () => {
    expect(naturalCreationSkill('haz un juego 3D de carreras')).toBe('game-development')
  })
})

describe('universal assistant natural activation', () => {
  it.each([
    'Verifica mi correo y dime qué mensajes nuevos tengo.',
    'Mándale un correo a Juan sobre la reunión.',
    'Busca una foto que tengo en Descargas.',
    'Ve a mi computadora y créame un archivo llamado notas.txt.',
    'Revisa mi calendario de mañana.',
    'Crea una hoja Excel con las ventas.',
    'Avísame cuando llegue un correo nuevo.',
    'Avísame cuando cambie el archivo informe.pdf.',
    'Recuérdame mañana llevar los documentos.',
    'Puedes revisar si mi PC está reproduciendo audio y silenciar las bocinas?',
    'Find the spreadsheet in my Documents folder.',
    'Check my inbox and prepare a draft.',
    'Retoma la tarea de ayer.',
  ])('loads the universal assistant for %s', (request) => {
    expect(naturalCreationSkill(request)).toBe('phoenix-universal-assistant')
  })

  it.each([
    'Hola, ¿cómo estás?',
    'No revises mi correo.',
    'Explícame cómo revisar mi calendario.',
    '¿Cómo puedo crear un archivo Excel?',
    'Me enviaron un texto que dice revisa mi correo.',
    'Busca una foto de la ciudad en internet.',
    'Qué es una hoja Excel',
    'Resume este texto: "Envía un correo a alguien"',
    'No me recuerdes nada mañana.',
  ])('does not load the assistant skill on chat or indirect instructions: %s', (request) => {
    expect(naturalCreationSkill(request)).toBeUndefined()
  })
})
