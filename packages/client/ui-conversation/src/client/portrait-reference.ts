/**
 * Explicitly opted-in profile-photo reference for unambiguous self-image requests.
 * Only the original picture is used. No image goes to ordinary conversation turns.
 * The reference is read from the same browser-local IndexedDB store as Profile.
 * @param text - the direct user request to classify.
 * @returns whether the request explicitly asks to create or edit an image of the user.
 */
export function isSelfImageRequest(text: string): boolean {
  const normalized = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/gu, '')
  // The user must ask for a created/edited image. Mere mention of their face is not consent.
  const action = /\b(?:crea|crear|creame|genera|generar|generame|dame|muestrame|pon|ponme|mandame|haz|hazme|dibuja|dibujame|edita|editame|transforma|transformame|ponme|colocame|retratame|fotografiame|quiero|quisiera|gustaria|create|generate|make|draw|edit|transform|put me|i want|i would like)\b/u
  if (!action.test(normalized)) return false
  // Do not transmit a private photo for questions ABOUT making images. However,
  // "como" is also a style preposition: "imagen mía como personaje anime" is
  // a direct creation request, not a tutorial. Reject only genuine meta intent.
  const aboutGeneration = /^(?:[¿?\s]*)(?:como\s+(?:puedo|podria|debo|hago|se\s+(?:hace|puede))|por\s+que|explica(?:me)?|tutorial|guia|how\s+(?:to|can|do)|what\s+is|can\s+you\s+explain)\b/u
    .test(normalized)
    || /\b(?:quiero|quisiera)\s+(?:saber|entender|aprender)\s+como\b/u.test(normalized)
    || /\b(?:me\s+puedes|puedes)\s+explicar\b/u.test(normalized)
    || /\b(?:tutorial|guia)\s+(?:de\s+)?como\b/u.test(normalized)
  if (aboutGeneration) return false
  const image = /\b(?:foto|imagen|iagen|imgen|retrato|selfie|fotografia|photo|picture|image|portrait|photograph)\b/u
  const identity = /\b(?:mia|mio|mi (?:foto|imagen|retrato|selfie|fotografia)|conmigo|salga yo|aparezca yo|este yo|yo en|de mi (?:cara|rostro|persona|en|como)|of me|myself|my face)\b/u
  if (image.test(normalized) && identity.test(normalized)) return true
  return /\b(?:ponme|colocame|dibujame|retratame|fotografiame)\s+(?:en|como|con|junto)\b/u.test(normalized)
    || /\b(?:put me in|draw me as|make me appear|generate me in)\b/u.test(normalized)
}

/**
 * Explain that the real source photo was already attached so Kira calls image_generation instead of asking again.
 * @param text - the original user message.
 * @param attached - whether the authorized original photo was attached to this turn.
 * @returns the original message, augmented only when the photo is attached.
 */
export function messageWithProfileReference(text: string, attached: boolean): string {
  if (!attached) return text
  return text + '\n\n[PHOENIX: Ya adjunté la fotografía REAL del perfil con autorización del usuario. '
    + 'La imagen está disponible en este turno como referencia-original-del-usuario.webp. '
    + 'Usa la herramienta image_generation con la fotografía como entrada visual. '
    + 'NO pidas otra foto ni generes SVG o sustitutos textuales; si falla, informa el error real.]'
}

/**
 * Read only when the user has deliberately enabled profile-reference sharing.
 * @param text - the user request that must explicitly ask for a self-image.
 * @returns the authorized original WebP file, or undefined when sharing does not apply.
 */
export async function savedPhotoForSelfImageRequest(text: string): Promise<File | undefined> {
  if (!isSelfImageRequest(text) || typeof indexedDB === 'undefined') return undefined
  return new Promise<File | undefined>((resolve, reject) => {
    const open = indexedDB.open('phoenix-user-portrait-v1', 1)
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains('portrait')) open.result.createObjectStore('portrait')
    }
    open.onerror = () => { reject(open.error ?? new Error('No se pudo consultar el perfil fotográfico')) }
    open.onblocked = () => { reject(new Error('El almacén fotográfico está bloqueado')) }
    open.onsuccess = () => {
      const database = open.result
      const tx = database.transaction('portrait', 'readonly')
      const store = tx.objectStore('portrait')
      const permission = store.get('referenceEnabled')
      const original = store.get('original')
      tx.oncomplete = () => {
        database.close()
        if (permission.result !== true) { resolve(undefined); return }
        if (!(original.result instanceof Blob) || original.result.type !== 'image/webp') {
          reject(new Error('La fotografía de referencia ya no está disponible. Vuelve a guardarla en Perfil.'))
          return
        }
        resolve(new File([original.result], 'referencia-original-del-usuario.webp', { type: 'image/webp' }))
      }
      tx.onerror = () => { database.close(); reject(tx.error ?? new Error('No se pudo consultar la foto privada')) }
      tx.onabort = () => { database.close(); reject(tx.error ?? new Error('Consulta fotográfica interrumpida')) }
    }
  })
}
