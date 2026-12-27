"""Render every page of a small authorized medical PDF locally; no execution of document actions."""
import hashlib
import importlib.metadata
import json
import math
import os
from pathlib import Path
import re
import socket
import sys

MAX_PAGES=4
MAX_PDF=32*1024**2
MAX_PAGE_BYTES=6*1024**2
MAX_TEXT=20000

def sha(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file,"sha256").hexdigest()

def convert_pdf(source,job):
    import pypdfium2 as pdf
    if importlib.metadata.version("pypdfium2")!="5.16.1" or importlib.metadata.version("Pillow")!="13.0.0":
        raise ValueError("pdf-runtime-version")
    if not source.is_file() or source.is_symlink() or not 0<source.stat().st_size<=MAX_PDF:
        raise ValueError("pdf-input-size")
    data=source.read_bytes()
    if not data.startswith(b"%PDF-"):
        raise ValueError("pdf-header")
    doc=pdf.PdfDocument(data)
    try:
        count=len(doc)
        if not 1<=count<=MAX_PAGES:
            raise ValueError("pdf-page-budget")
        # Validate every page before generating any derivative. Do not silently
        # drop pages or downscale a document that exceeds the qualified profile.
        for i in range(count):
            page=doc[i]
            try:
                dimensions=[math.ceil(x*2.5) for x in page.get_size()]
                if min(dimensions)<1 or max(dimensions)>3200 or math.prod(dimensions)>8_000_000:
                    raise ValueError("pdf-page-geometry-budget")
            finally:
                page.close()
        images=[]
        text=[]
        total=0
        for i in range(count):
            path=job/f"page-{i+1}.png"
            if path.exists():
                raise ValueError("existing-render-preserved")
            page=doc[i]
            try:
                textpage=page.get_textpage()
                try:
                    content=textpage.get_text_bounded()
                finally:
                    textpage.close()
                text.append(f"Page {i+1} of {count}:\n"+(content if content.strip() else "[No embedded text; inspect page image]"))
                if sum(map(len,text))>MAX_TEXT:
                    raise ValueError("pdf-text-budget")
                bitmap=page.render(scale=2.5)
                try:
                    image=bitmap.to_pil().convert("RGB")
                    try:
                        image.save(path,"PNG")
                        width,height=image.size
                    finally:
                        image.close()
                finally:
                    bitmap.close()
                size=path.stat().st_size
                total+=size
                if not 0<size<=MAX_PAGE_BYTES or total>24*1024**2:
                    raise ValueError("pdf-render-budget")
                images.append({"page":i+1,"file":path.name,"sha256":sha(path),"bytes":size,"width":width,"height":height})
            finally:
                page.close()
        out=job/"text.txt"
        with out.open("x",encoding="utf-8",newline="\n") as file:
            file.write("\n\n".join(text))
        return {"status":"succeeded","sourceSha256":sha(source),"pages":count,"renderScale":2.5,
                "textSha256":sha(out),"images":images}
    finally:
        doc.close()

def convert_webp(source,job):
    """Decode the stored single-frame WebP and encode lossless PNG without resizing."""
    from PIL import Image
    if importlib.metadata.version("Pillow")!="13.0.0":
        raise ValueError("image-runtime-version")
    if not source.is_file() or source.is_symlink() or not 12<=source.stat().st_size<=12*1024**2:
        raise ValueError("image-source-budget")
    with source.open("rb") as file:
        header=file.read(12)
    if header[:4]!=b"RIFF" or header[8:12]!=b"WEBP" or int.from_bytes(header[4:8],"little")+8!=source.stat().st_size:
        raise ValueError("image-webp-header")
    output=job/"image.png"
    if output.exists():
        raise ValueError("existing-render-preserved")
    with Image.open(source) as image:
        width,height=image.size
        if image.format!="WEBP" or getattr(image,"n_frames",1)!=1 or image.mode not in ("RGB","RGBA"):
            raise ValueError("image-not-single-webp")
        if min(width,height)<1 or max(width,height)>8192 or width*height>8_000_000:
            raise ValueError("image-geometry-budget")
        image.load()
        pixels=image.tobytes()
        # Pillow decodes the exact stored normalized image; do not propagate
        # EXIF metadata, resize, enhance, color-shift or reconvert lossily.
        clean=Image.frombytes(image.mode,image.size,pixels)
        try:
            clean.save(output,"PNG")
        finally:
            clean.close()
        if not 0<output.stat().st_size<=12*1024**2:
            raise ValueError("image-png-budget")
        with Image.open(output) as verify:
            verify.load()
            if verify.size!=image.size or verify.mode!=image.mode or verify.tobytes()!=pixels:
                raise ValueError("image-pixel-integrity")
    return {"status":"succeeded","sourceSha256":sha(source),"outputSha256":sha(output),"width":width,
            "height":height,"bytes":output.stat().st_size,"format":"png"}

def offline(*args,**kwargs):
    raise OSError("expert-pdf-network-disabled")

def run_job(request):
    root=Path(os.environ["PHOENIX_EXPERT_ROOT"]).resolve(strict=True)
    job_id=request.get("jobId")
    if not isinstance(job_id,str) or not re.fullmatch(r"[a-f0-9-]{36}",job_id):
        raise ValueError("invalid-job-id")
    job=(root/"jobs"/job_id).resolve(strict=True)
    if not job.is_relative_to(root/"jobs"):
        raise ValueError("unsafe-job-root")
    mode=request.get("mode","pdf")
    if mode=="pdf":
        result=convert_pdf(job/"report.pdf",job)
        receipt=job/"pdf-receipt.json"
    elif mode=="webp":
        result=convert_webp(job/"image.webp",job)
        receipt=job/"image-receipt.json"
    else:
        raise ValueError("unsupported-document-mode")
    with receipt.open("x",encoding="utf-8") as file:
        json.dump(result,file,separators=(",",":"))

if __name__=="__main__":
    socket.socket.connect=offline
    socket.socket.connect_ex=offline
    socket.getaddrinfo=offline
    try:
        data=sys.stdin.read(8193)
        if len(data)>8192:
            raise ValueError("request-too-large")
        run_job(json.loads(data))
    except Exception:
        print("local-pdf-conversion-failed",file=sys.stderr)
        raise SystemExit(1)