/** WAV container for explicitly sent voice notes only. Calls are not persisted. */
export function pcmWave(pcm:Buffer):Buffer {
  if(pcm.length<640||pcm.length>960000||pcm.length%2)throw Error('Invalid note duration')
  const wav=Buffer.alloc(44+pcm.length)
  wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8)
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22)
  wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34)
  wav.write('data',36);wav.writeUInt32LE(pcm.length,40);pcm.copy(wav,44)
  return wav
}
