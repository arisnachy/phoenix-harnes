import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nativeLengthFormIntent } from '../src/native-length-form-intent.ts'
import { interactiveMiniAppIntent } from '../src/interactive-mini-app.ts'

const exact = "Crea una interfaz inteligente interactiva dentro del chat, no una p\u00e1gina HTML ni una respuesta de texto. Quiero convertir longitudes de metros a kil\u00f3metros y cent\u00edmetros en tiempo real. Control deslizante de 0 a 250 metros, paso 1, inicial 10 metros, reiniciar y mostrar los resultados de forma exacta, no redondeada. Debe seguir funcionando sin conexi\u00f3n y sin otra llamada al modelo al mover el control. Datos ficticios. Usa los componentes nativos del chat."
test('native length form route does not offer Canvas for explicit native conversion', () => {
  for (const text of [
    exact,
    'Crea un conversor interactivo de longitud',
    'Build a length converter with a slider',
    'Crea una interfaz inteligente para convertir metros a centimetros con un deslizador, sin HTML.',
    'Quiero convertir m/km/cm en tiempo real usando componentes nativos del chat.',
    'Create a native interactive interface in chat to convert meters to kilometers with a slider. No HTML.',
    'Haz una calculadora interactiva que convierta mm a km.',
    'Crea una interfaz interactiva para convertir m→cm con un deslizador.',
    'Crea una interfaz inteligente para convertir metros a cm y km, mostrar resultados en vivo.',
    'Crea una interfaz inteligente para convertir metros a cm, km y mm en tiempo real.',
    'Create a native interactive interface to convert meters to centimeters, and millimeters with a slider.',
    'Build a native interactive interface to convert meters to centimeters and millimeters with a slider.',
  ]) {
    assert.equal(nativeLengthFormIntent(text), true, text)
    assert.equal(interactiveMiniAppIntent(text), false, text)
  }
})
test('ordinary conversions, web artifacts and unrelated forms keep their route', () => {
  for (const text of [
    'Convierte 125 metros a kilometros.',
    'How many centimeters are in 3 meters?',
    'What is a length converter?',
    'Explain how to build an interactive length converter.',
    'Crea un articulo sobre conversores de longitud con una interfaz interactiva.',
    'Crea una pagina web con un conversor de longitud y slider.',
    'Crea un conversor interactivo de longitud en HTML.',
    'Create an interactive calculator to convert meters to feet.',
    'Crea una interfaz inteligente interactiva para convertir metros a cm usando Canvas.',
    'Crea una interfaz inteligente interactiva para convertir metros a cm utilizando Canvas.',
    'Crea una interfaz inteligente interactiva para convertir metros a cm en un Canvas.',
    'Create a native interactive interface converting meters to cm using Canvas.',
    'Crea una interfaz inteligente para convertir m a cm sin HTML pero usando Canvas.',
    'Crea una interfaz interactiva para convertir m a cm y decimetros.',
    'Crea una interfaz interactiva para convertir m a cm y dm.',
    'Crea una interfaz interactiva para convertir m a cm y hectometros.',
    'Crea una interfaz interactiva para convertir m a cm y dam.',
    'Crea una interfaz interactiva para convertir m a cm y µm.',
    'Create a native interactive converter from meters to cm and nanometers.',
    'Crea un conversor interactivo de longitud para todas las unidades.',
    'Crea una interfaz inteligente interactiva para convertir metros a centímetros y convertir kilogramos a libras.',
    'Crea una interfaz inteligente interactiva para convertir m a cm y Fahrenheit.',
    'Crea una interfaz interactiva para convertir m a cm y squibbles.',
    'Crea una interfaz interactiva para convertir m a cm, squibbles.',
    'Create a native interactive interface converting meters to centimeters and parsecs.',
    'Create an interactive converter for length and temperature with a slider.',
    'Crea un conversor interactivo de longitud y otra dimensión.',
    'Crea una interfaz interactiva para convertir m a cm. Convierte también km a mm.',
    'Crea una interfaz interactiva para convertir m a cm y cm a mm.',
    'Crea una interfaz inteligente interactiva para convertir metros a cm y km a mm.',
    'Crea una interfaz inteligente interactiva para convertir m a cm. Tambien kg a lb.',
    'Build an interactive converter to convert m to cm plus kg to lb.',
    'Crea una interfaz interactiva para convertir m a cm; kg a lb.',
    'Crea una interfaz interactiva para convertir m a cm en tiempo real y kg a lb.',
    'Crea una interfaz interactiva para convertir m a cm y km→mm.',
    'Create a native interactive interface to convert m to cm. xyz to abc.',
    'Crea una interfaz inteligente interactiva para convertir metros a cm y mostrar kg y lb en otro control.',
    'Crea una interfaz inteligente interactiva para convertir metros a cm. Mostrar °C y °F en otro control.',
    'Create an interactive interface to convert m to cm. Display kg and lbs.',
    'Create an interactive interface to convert m to cm. Display °F.',
    'Crea una interfaz interactiva para convertir m a cm con otro control.',
    'Crea una interfaz interactiva para convertir m a smoot y muestra km en el control.',
    'Crea una calculadora de IMC.',
    'Crea un simulador de un pendulo para ajustar longitud y gravedad.',
    'Crea una interfaz inteligente para convertir metros a cm y envia un correo.',
    'Crea una interfaz interactiva para convertir metros a centimetros y publica una pagina web.',
    'No quiero una interfaz interactiva; convierte m a km.',
    'Crea un conversor interactivo, pero solo codigo.',
    'Crea una interfaz inteligente para convertir metros a cm. ' + 'x'.repeat(4097),
  ]) assert.equal(nativeLengthFormIntent(text), false, text)
  assert.equal(interactiveMiniAppIntent('Crea una calculadora de metros a centimetros interactiva en HTML.'), true)
  assert.equal(interactiveMiniAppIntent('Crea un simulador de un pendulo para ajustar longitud y gravedad.'), true)
})
