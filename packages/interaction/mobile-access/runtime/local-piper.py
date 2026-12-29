"""Persistent, CPU-only Piper mobile speech. Audio is emitted in bounded WAV frames."""
import base64
import io
import json
import re
import sys
import wave
from piper import PiperVoice

def emit(**fields):
    print(json.dumps(fields, ensure_ascii=True), flush=True)

def main():
    voice = PiperVoice.load(sys.argv[1], use_cuda=False)
    emit(type="ready")
    # Node writes UTF-8 JSON. Windows text pipes may otherwise default to cp1252.
    for raw in sys.stdin.buffer:
        line = raw.decode("utf-8", errors="strict")
        if len(line) > 12000:
            break
        request = json.loads(line)
        ident = request.get("id")
        text=request.get("text")
        if request.get("type") != "speak" or not isinstance(ident,str) or not isinstance(text,str) or len(text)>4000:
            break
        text = re.sub(r"\x60\x60\x60[\s\S]*?\x60\x60\x60", " ", text)
        text = re.sub(r"[*#_<>{}\[\]]", " ", text)
        sentences=re.findall(r"[^.!?]+[.!?]?",text)
        parts=[]
        for sentence in sentences:
            rest=sentence.strip()
            while len(rest)>200:
                cut=rest.rfind(" ",0,201)
                if cut<1: cut=200
                parts.append(rest[:cut]); rest=rest[cut:].strip()
            if rest: parts.append(rest)
        if len(parts)>60: raise SystemExit(2)
        seq=0
        for sentence in parts:
            sentence=sentence.strip()
            if not sentence:
                continue
            buffer=io.BytesIO()
            with wave.open(buffer, "wb") as out:
                voice.synthesize_wav(sentence, out)
            wav=buffer.getvalue()
            if len(wav)>8*1024*1024:
                raise SystemExit(2)
            for offset in range(0,len(wav),12288):
                part=wav[offset:offset+12288]
                emit(type="audio",id=ident,sequence=seq,endPart=offset+len(part)==len(wav),wav=base64.b64encode(part).decode("ascii"))
                seq+=1
        emit(type="done",id=ident)

if __name__=="__main__":
    main()
