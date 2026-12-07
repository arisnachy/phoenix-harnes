/** User-owned portrait. Kira and teammates retain separate agent identities. */
import { useEffect, useState } from 'react'
import type { ChangeEvent } from 'react'
import {
  activateAvatar, createFaceAvatar, deleteAvatar, normalizeAvatar,
  readAvatar, storeOriginalAvatar, storeStyledAvatar, subscribeAvatar,
  setAvatarReferenceEnabled, type AvatarSnapshot,
} from './avatar-store.ts'
import css from './UserAvatar.module.css'
import type { AvatarArtStyle } from './avatar-codex.ts'

/** Small reactive representation used by actual user bubbles and Settings. */
export function UserAvatar({ size = 36, className }: { size?: number; className?: string }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let revision = 0
    let current: string | undefined
    const replace = (next: string | undefined) => {
      if (current !== undefined) URL.revokeObjectURL(current)
      current = next
      setUrl(next)
    }
    const reload = () => {
      const request = ++revision
      void readAvatar().then((snapshot) => {
        // A newer notification may already have replaced or deleted this photo.
        if (request !== revision) return
        const photo = snapshot.mode === 'styled' ? snapshot.styled : snapshot.original
        replace(photo === undefined ? undefined : URL.createObjectURL(photo))
      }).catch(() => { if (request === revision) replace(undefined) })
    }
    reload()
    const unsubscribe = subscribeAvatar(reload)
    return () => {
      revision++
      unsubscribe()
      if (current !== undefined) URL.revokeObjectURL(current)
    }
  }, [])
  return <span className={[css.avatar, className].filter(Boolean).join(' ')} style={{ width: size, height: size }} data-user-avatar>
    {url === undefined ? <span aria-hidden="true">◉</span> : <img src={url} alt="" />}
  </span>
}
/** Only the full saved artwork is displayed here; the compact chat portrait uses the cropped blob. */
function SavedImage({ image }: { image: Blob }) {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    const url = URL.createObjectURL(image)
    setSrc(url)
    return () => { URL.revokeObjectURL(url) }
  }, [image])
  return src === undefined ? null : <img src={src} alt="Retrato guardado" />
}
const empty: AvatarSnapshot = { mode: 'original', referenceEnabled: false }

/** In-profile photo picker, real crop, original/restyle variants and local editing. */
export function AvatarPanel({ transformAvatar }: { transformAvatar: (photo: Blob, style?: AvatarArtStyle) => Promise<Blob> }) {
  const [stored, setStored] = useState<AvatarSnapshot>(empty)
  const [selected, setSelected] = useState<File>()
  const [preview, setPreview] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [artStyle, setArtStyle] = useState<AvatarArtStyle>('comic')
  const [suggestedStyle, setSuggestedStyle] = useState<AvatarArtStyle>('comic')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [zoom, setZoom] = useState(1)
  const [offsetX, setOffsetX] = useState(0)
  const [offsetY, setOffsetY] = useState(0)
  const [suggested, setSuggested] = useState<Blob>()
  const [suggestedUrl, setSuggestedUrl] = useState<string>()
  const [crop, setFaceCrop] = useState<{ source: Blob; zoom: number; image: Blob }>()
  const [faceCropUrl, setFaceCropUrl] = useState<string>()
  const [faceZoom, setFaceZoom] = useState(1)
  // Only the crop derived from the current portrait and zoom is saveable.
  const faceCrop = crop !== undefined && crop.source === suggested && crop.zoom === faceZoom ? crop.image : undefined
  const refresh = async () => { setStored(await readAvatar()) }
  useEffect(() => {
    void refresh().catch(() => { setError('No se pudo abrir el almacenamiento local de fotos.') })
    return subscribeAvatar(() => { void refresh().catch(() => {}) })
  }, [])
  useEffect(() => {
    if (selected === undefined) { setPreview(undefined); return }
    const url = URL.createObjectURL(selected)
    setPreview(url)
    return () => { URL.revokeObjectURL(url) }
  }, [selected])
  useEffect(() => {
    if (suggested === undefined) { setSuggestedUrl(undefined); return }
    const next = URL.createObjectURL(suggested)
    setSuggestedUrl(next)
    return () => { URL.revokeObjectURL(next) }
  }, [suggested])
  useEffect(() => {
    if (suggested === undefined) { setFaceCrop(undefined); return }
    let active = true
    void createFaceAvatar(suggested, faceZoom).then((cropped) => {
      if (active) setFaceCrop({ source: suggested, zoom: faceZoom, image: cropped })
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : 'No se pudo recortar la cara.')
    })
    return () => { active = false }
  }, [suggested, faceZoom])
  useEffect(() => {
    if (faceCrop === undefined) { setFaceCropUrl(undefined); return }
    const next = URL.createObjectURL(faceCrop)
    setFaceCropUrl(next)
    return () => { URL.revokeObjectURL(next) }
  }, [faceCrop])
  const act = async (operation: () => Promise<void>, success: string) => {
    setBusy(true); setError(''); setMessage('')
    try {
      await operation()
      await refresh()
      setMessage(success)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo completar la operación') }
    finally { setBusy(false) }
  }
  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file === undefined) return
    if (file.size > 8 * 1024 * 1024
      || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setError('Selecciona una imagen PNG, JPEG o WebP de máximo 8 MB.')
      return
    }
    setSelected(file); setSuggested(undefined); setFaceCrop(undefined); setError(''); setMessage('')
    setZoom(1); setOffsetX(0); setOffsetY(0)
  }
  const save = () => {
    if (selected === undefined) return
    void act(async () => {
      const prepared = await normalizeAvatar(selected, zoom, offsetX, offsetY)
      await storeOriginalAvatar(prepared)
      setSelected(undefined)
    }, 'Tu fotografía se guardó en este dispositivo.')
  }
  const transform = () => {
    if (stored.original === undefined || busy) return
    const requestedStyle = artStyle
    setSuggested(undefined); setFaceCrop(undefined)
    void act(async () => {
      const result = await transformAvatar(stored.original as Blob, requestedStyle)
      setSuggestedStyle(requestedStyle)
      setFaceZoom(1)
      setFaceCrop(undefined)
      setSuggested(result)
    }, 'Retrato generado. Comprueba que conserva tu identidad antes de guardarlo.')
  }
  const confirm = () => {
    if (suggested === undefined || faceCrop === undefined) return
    void act(async () => {
      const latest = await readAvatar()
      if (latest.original === undefined) {
        throw new Error('Guarda primero una fotografía original para activar un retrato.')
      }
      await storeStyledAvatar(faceCrop, suggested, suggestedStyle)
      setSuggested(undefined)
      setFaceCrop(undefined)
    }, 'Retrato estilo Kira guardado. Tu foto original sigue disponible.')
  }
  return (
    <section className={css.panel} aria-labelledby="user-avatar-title">
      <h3 className={css.heading} id="user-avatar-title">Mi avatar</h3>
      <p className={css.hint}>
        Tu foto es tuya, no un agente del equipo. Se conserva en este navegador o instalación de PHOENIX,
        no se comparte salvo cuando autorizas expresamente una transformación o una referencia.
      </p>
      <div className={css.top}>
        <UserAvatar size={76} />
        <div className={css.details}>
          <strong>
            {stored.mode === 'styled' ? 'Tu retrato PHOENIX'
              : stored.original === undefined ? 'Sin foto personal' : 'Tu fotografía original'}
          </strong>
          <span>Visible junto a tus mensajes, con tu propia identidad.</span>
        </div>
      </div>
      <label className={css.pick} htmlFor="user-avatar-upload">Subir fotografía</label>
      <input
        className={css.file} id="user-avatar-upload" aria-label="Seleccionar una fotografía"
        type="file" accept="image/png,image/jpeg,image/webp" onChange={choose} disabled={busy}
      />
      {selected !== undefined && preview !== undefined ? (
        <div className={css.editor}>
          <p className={css.hint}>Ajusta el encuadre antes de guardar la imagen. Se eliminan los metadatos personales.</p>
          <div className={css.preview}>
            <img
              src={preview} alt="Vista previa de la fotografía"
              style={{ transform: `scale(${zoom})`, objectPosition: `${50 + offsetX * 50}% ${50 + offsetY * 50}%` }}
            />
          </div>
          <label>
            Acercar
            <input aria-label="Acercar" type="range" min="1" max="3" step=".1" value={zoom}
              onChange={(e) => { setZoom(Number(e.target.value)) }} />
          </label>
          <label>
            Encuadre horizontal
            <input aria-label="Encuadre horizontal" type="range" min="-1" max="1" step=".1" value={offsetX}
              onChange={(e) => { setOffsetX(Number(e.target.value)) }} />
          </label>
          <label>
            Encuadre vertical
            <input aria-label="Encuadre vertical" type="range" min="-1" max="1" step=".1" value={offsetY}
              onChange={(e) => { setOffsetY(Number(e.target.value)) }} />
          </label>
          <div className={css.actions}>
            <button type="button" onClick={save} disabled={busy}>Guardar foto</button>
            <button type="button" onClick={() => { setSelected(undefined) }} disabled={busy}>Cancelar</button>
          </div>
        </div>
      ) : null}
      {stored.original !== undefined ? (
        <div className={css.actions}>
          <button type="button" disabled={busy || stored.mode === 'original'}
            onClick={() => { void act(() => activateAvatar('original'), 'Foto original restaurada.') }}>
            Volver a mi foto real
          </button>
          {stored.styled !== undefined && (
            <button type="button" disabled={busy || stored.mode === 'styled'}
              onClick={() => { void act(() => activateAvatar('styled'), 'Retrato PHOENIX activado.') }}>
              Usar retrato
            </button>
          )}
          <button type="button" className={css.danger} disabled={busy}
            onClick={() => {
              setSuggested(undefined)
              setFaceCrop(undefined)
              void act(deleteAvatar, 'Avatar eliminado de este dispositivo.')
            }}>
            Eliminar foto
          </button>
        </div>
      ) : null}
      {stored.styledFull !== undefined && (
        <div className={css.fullSaved}>
          <SavedImage image={stored.styledFull} />
          <div className={css.details}><strong>Retrato guardado</strong><span>{stored.styledStyle === 'comic' ? 'Kira Team Comic' : stored.styledStyle === 'cinematic' ? 'Cinematográfico' : 'Estilo anterior sin identificar'}</span><span>Seleccionar otro estilo no cambia esta imagen hasta generar y guardar un nuevo retrato.</span></div>
        </div>
      )}
      {stored.original !== undefined && (
        <label className={css.referenceOption}>
          <input type="checkbox" checked={stored.referenceEnabled} disabled={busy} onChange={(event) => {
            void act(() => setAvatarReferenceEnabled(event.target.checked), event.target.checked
              ? 'Tu foto original será referencia en peticiones explícitas de imágenes donde aparezcas.'
              : 'La referencia automática está desactivada.')
          }} />
          <span>
            <strong>Usar mi rostro como referencia en nuevas imágenes</strong>
            <small>
              Solo cuando pidas expresamente una imagen en la que aparezcas tú.
              Se adjuntará la foto original a esa solicitud y podrá enviarse al proveedor de IA elegido;
              no se envía en conversaciones ordinarias. Puedes desactivarlo cuando quieras.
            </small>
          </span>
        </label>
      )}
      {stored.original !== undefined && (
        <div className={css.transform}>
          <h4>Convertir foto al estilo Kira</h4>
          <p className={css.hint}>
            Codex toma tu fotografía original como referencia. Elige un avatar de cómic cute o un retrato cinematográfico,
            siempre con el rostro y los hombros como protagonistas.
            No necesitas configurar un servidor local ni una clave API adicional.
            La foto original siempre se conserva.
          </p>
          <div className={css.actions}>
            <label className={css.stylePicker}>Estilo <select aria-label="Estilo del avatar" value={artStyle} disabled={busy} onChange={(event) => { setArtStyle(event.currentTarget.value === 'comic' ? 'comic' : 'cinematic'); setSuggested(undefined); setFaceCrop(undefined) }}><option value="comic">Kira Team Comic</option><option value="cinematic">Cinematográfico clásico</option></select></label>
            <button type="button" className={css.primary} disabled={busy} onClick={transform}>
              {busy ? 'Generando retrato…' : artStyle === 'comic' ? 'Generar cómic' : 'Generar retrato'}
            </button>
          </div>
          {suggested !== undefined && suggestedUrl !== undefined && (
            <div className={css.candidate}>
              <strong>Nuevo resultado · {suggestedStyle === 'comic' ? 'Kira Team Comic' : 'Cinematográfico'}</strong>
              <p className={css.hint}>Confirma que el rostro y el estilo son correctos antes de guardarlo.</p>
              <div className={css.previewPair}>
                <div className={css.previewFull}>
                  <img src={suggestedUrl} alt="Composición completa generada por Codex" />
                  <span>Nuevo retrato</span>
                </div>
                <div className={css.previewFace}>
                  {faceCrop !== undefined && faceCropUrl !== undefined && <img src={faceCropUrl} alt="Recorte facial del avatar" />}
                  <span>Avatar: solo rostro</span>
                </div>
              </div>
              <label className={css.faceZoom}>
                Acercar rostro
                <input type="range" min="0.8" max="1.5" step="0.1" value={faceZoom}
                  onChange={(event) => { setFaceZoom(Number(event.target.value)) }}
                  aria-label="Acercar rostro para el avatar" />
              </label>
              <p className={css.hint}>
                Guarda la imagen completa y el recorte facial por separado. El chat usa
                únicamente el avatar del rostro sobre un fondo claro.
              </p>
              <div className={css.actions}>
                <button type="button" className={css.primary} disabled={busy || faceCrop === undefined} onClick={confirm}>
                  Guardar retrato
                </button>
                <button type="button" disabled={busy} onClick={() => { setSuggested(undefined) }}>
                  Descartar
                </button>
              </div>
            </div>
          )}
          <p className={css.hint}>
            La transformación envía la fotografía normalizada al generador Codex/ChatGPT configurado
            en PHOENIX. Si no está disponible, verás el error real sin perder la imagen original.
          </p>
        </div>
      )}
      {error !== '' && <p className={css.error} role="alert">{error}</p>}
      {message !== '' && <p className={css.success} role="status">{message}</p>}
    </section>
  )
}
