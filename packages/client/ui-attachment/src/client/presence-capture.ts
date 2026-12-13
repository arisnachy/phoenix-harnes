/**
 * Captures one explicitly selected screen or camera frame, then stops the stream.
 * The resulting file remains a local draft until the user submits it.
 * @param signal - Cancels the request or discards the frame if capture is interrupted.
 * @param source - The device or surface to capture; defaults to the screen chooser.
 * @returns A JPEG file containing the single captured frame.
 */
export async function capturePresenceFrame(signal:AbortSignal,source:'screen'|'camera'='screen'):Promise<File>{
  const isAborted = (): boolean => signal.aborted
  if(isAborted())throw Error('CAPTURE_CANCELLED')
  const media: MediaDevices | undefined = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices
  if(!media || (source==='screen' && typeof media.getDisplayMedia !== 'function') || (source==='camera' && typeof media.getUserMedia !== 'function'))throw Error('CAPTURE_UNSUPPORTED')
  const stream=source==='screen'?await media.getDisplayMedia({ video:true,audio:false }):await media.getUserMedia({ video:{ width:{ ideal:1280 },height:{ ideal:720 } },audio:false })
  let video:HTMLVideoElement|undefined
  try{
    if(isAborted())throw Error('CAPTURE_CANCELLED')
    video=document.createElement('video');video.muted=true;video.playsInline=true
    const element=video
    await new Promise<void>((resolve,reject)=>{
      const track=stream.getVideoTracks().at(0)
      if(!track||track.readyState==='ended'||isAborted()){reject(Error('CAPTURE_CANCELLED'));return}
      const cleanup=()=>{clearTimeout(timer);element.removeEventListener('loadeddata',ready);element.removeEventListener('error',failed);signal.removeEventListener('abort',cancelled);track.removeEventListener('ended',cancelled)}
      const ready=()=>{cleanup();resolve()}
      const failed=()=>{cleanup();reject(Error('CAPTURE_FRAME_UNAVAILABLE'))}
      const cancelled=()=>{cleanup();reject(Error('CAPTURE_CANCELLED'))}
      const timer=setTimeout(failed,5000)
      element.addEventListener('loadeddata',ready,{ once:true })
      element.addEventListener('error',failed,{ once:true })
      track.addEventListener('ended',cancelled,{ once:true })
      signal.addEventListener('abort',cancelled,{ once:true })
      element.srcObject=stream
      void element.play().catch(failed)
      if(element.readyState>=2)ready()
    })
    if(isAborted()||!element.videoWidth||!element.videoHeight)throw Error('CAPTURE_FRAME_UNAVAILABLE')
    const scale=Math.min(1,1600/Math.max(element.videoWidth,element.videoHeight))
    const canvas=document.createElement('canvas')
    canvas.width=Math.max(1,Math.round(element.videoWidth*scale))
    canvas.height=Math.max(1,Math.round(element.videoHeight*scale))
    const context=canvas.getContext('2d')
    if(!context)throw Error('CAPTURE_FRAME_UNAVAILABLE')
    context.drawImage(element,0,0,canvas.width,canvas.height)
    // Stop sharing before encoding the single still frame.
    for(const track of stream.getTracks())track.stop()
    element.pause();element.srcObject=null
    const blob=await new Promise<Blob>((resolve,reject)=>{ canvas.toBlob((value)=>{ if(value) resolve(value); else reject(Error('CAPTURE_FRAME_UNAVAILABLE')) },'image/jpeg',0.82) })
    if(isAborted())throw Error('CAPTURE_CANCELLED')
    if(blob.type!=='image/jpeg'||blob.size>4_000_000)throw Error('CAPTURE_FRAME_LIMIT')
    return new File([blob],source==='screen'?'phoenix-screen.jpg':'phoenix-camera.jpg',{ type:'image/jpeg' })
  }finally{
    for(const track of stream.getTracks())if(track.readyState!=='ended')track.stop()
    if(video){video.pause();video.srcObject=null}
  }
}
