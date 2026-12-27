"""PHOENIX local ECG-FM worker. Only verified digital signals; no image digitization,
diagnostic conclusion, patient data logging, remote model lookup, or arbitrary checkpoint.
"""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import socket
import sys
import time

LEADS=["I","II","III","aVR","aVL","aVF","V1","V2","V3","V4","V5","V6"]
MODEL_SHA="f3e07588ee808d7e1e9e5608a997c9132883239518349f0565fd890590617b3d"
SOURCE_MANIFEST_SHA="f471006f184c348efbc5b0ea6035a1207aa8bc3f31f1ad44918517e6c91540e7"
LABEL_SHA="6ca84731ef17c92ce63169eb99e2378e3c7ecbbc7c802abd8cce0f376c3f90d5"

def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()

def validate_source(data):
    if data.get("sampleRateHz")!=500 or data.get("unit")!="mV":
        raise ValueError("unsupported-signal-rate-or-unit")
    leads=data.get("leads")
    if not isinstance(leads,list) or len(leads)!=12 or [x.get("name") for x in leads]!=LEADS:
        raise ValueError("invalid-lead-order")
    n=len(leads[0].get("samples",[]))
    if n<2500 or n>30000 or n%2500!=0:
        raise ValueError("invalid-window")
    for lead in leads:
        samples=lead.get("samples")
        if not isinstance(samples,list) or len(samples)!=n or any(type(x) not in (int,float) or not math.isfinite(x) for x in samples):
            raise ValueError("invalid-samples")
    if all(all(x==lead["samples"][0] for x in lead["samples"]) for lead in leads):
        raise ValueError("flat-signal")
    return n

def disable_external_network():
    connect=socket.socket.connect
    connect_ex=socket.socket.connect_ex
    gai=socket.getaddrinfo
    def check(sock,address):
        if sock.family in (socket.AF_INET,socket.AF_INET6) and (not isinstance(address,tuple) or address[0] not in ("127.0.0.1","::1","localhost")):
            raise OSError("expert-external-network-disabled")
    def c(sock,address):
        check(sock,address)
        return connect(sock,address)
    def cx(sock,address):
        check(sock,address)
        return connect_ex(sock,address)
    def g(host,*args,**kwargs):
        if host not in (None,"127.0.0.1","::1","localhost"):
            raise OSError("expert-external-dns-disabled")
        return gai(host,*args,**kwargs)
    socket.socket.connect=c
    socket.socket.connect_ex=cx
    socket.getaddrinfo=g

def load_model(root,device):
    os.environ["TORCH_FORCE_WEIGHTS_ONLY_LOAD"]="1"
    os.environ["HF_HUB_OFFLINE"]="1"
    os.environ["TRANSFORMERS_OFFLINE"]="1"
    os.environ["PYTHONDONTWRITEBYTECODE"]="1"
    sys.dont_write_bytecode=True
    runtime=(root/"runtime"/"ecg-fm").resolve(strict=True)
    source=(runtime/"fairseq-signals-source-verified").resolve(strict=True)
    if not source.is_relative_to(runtime) or not runtime.is_relative_to(root):
        raise ValueError("unsafe-source")
    manifest=runtime/"source-manifest.json"
    if digest(manifest)!=SOURCE_MANIFEST_SHA or digest(runtime/"label_def.csv")!=LABEL_SHA:
        raise ValueError("source-manifest-integrity")
    files=json.loads(manifest.read_text(encoding="utf-8"))["files"]
    expected={item["file"] for item in files}
    present={p.relative_to(source).as_posix() for p in source.rglob("*") if p.is_file()}-{"source-receipt.json"}
    if expected!=present:
        raise ValueError("unexpected-source-file")
    for entry in files:
        f=(source/entry["file"]).resolve(strict=True)
        if not f.is_relative_to(source) or f.stat().st_size!=entry["bytes"] or digest(f)!=entry["sha256"]:
            raise ValueError("source-integrity")
    path=(root/"ECG-FM"/"mimic_iv_ecg_finetuned.pt").resolve(strict=True)
    if not path.is_relative_to(root) or digest(path)!=MODEL_SHA:
        raise ValueError("checkpoint-integrity")
    sys.path.insert(0,str(source))
    import torch
    import importlib.metadata
    if torch.__version__!="2.11.0+cu128" or importlib.metadata.version("ecg-transform")!="0.1.3":
        raise ValueError("runtime-version-mismatch")
    if torch.serialization.get_unsafe_globals_in_checkpoint(path):
        raise ValueError("unsafe-checkpoint")
    from fairseq_signals.models import build_model_from_checkpoint
    if device=="cuda" and not torch.cuda.is_available():
        raise ValueError("qualified-gpu-required")
    torch.set_num_threads(2)
    model=build_model_from_checkpoint(path)
    model.eval()
    model.to(device=device,dtype=torch.float32)
    return model

def score(model,data,device):
    import numpy as np
    import torch
    from ecg_transform.inp import ECGInput,ECGMetadata
    from ecg_transform.t.scale import Standardize
    n=validate_source(data)
    raw=np.asarray([x["samples"] for x in data["leads"]],dtype=np.float32)
    if not np.isfinite(raw).all():
        raise ValueError("invalid-numeric-range")
    meta=ECGMetadata(500,n,list(LEADS),"mV",0,n)
    # Publisher tutorial standardizes per lead before nonoverlapping segmentation.
    standardized=Standardize()([ECGInput(raw,meta)])[0].signal
    result=[]
    with torch.inference_mode():
        for start in range(0,n,2500):
            source=torch.from_numpy(np.ascontiguousarray(standardized[:,start:start+2500])).unsqueeze(0).to(device=device,dtype=torch.float32)
            logits=model(source=source)["out"]
            if tuple(logits.shape)!=(1,17) or not torch.isfinite(logits).all():
                raise ValueError("invalid-model-output")
            result.append(torch.sigmoid(logits)[0].cpu().tolist())
    return result


REPORT_LABELS_ES=[
    "Calidad deficiente de datos","Ritmo sinusal","Extrasístole ventricular","Taquicardia",
    "Taquicardia ventricular","Taquicardia supraventricular con aberrancia","Fibrilación auricular",
    "Aleteo auricular","Bradicardia","Conducción por vía accesoria","Bloqueo auriculoventricular",
    "Bloqueo AV de primer grado","Bloqueo bifascicular","Bloqueo de rama derecha",
    "Bloqueo de rama izquierda","Infarto (categoría general)","Marcapasos electrónico",
]

def render_cardio_report(data,scores,input_sha,path):
    """Research-only report of actual signal and uncalibrated model output."""
    n=validate_source(data)
    if not re.fullmatch(r"[a-f0-9]{64}",input_sha):
        raise ValueError("invalid-report-input-hash")
    if not isinstance(scores,list) or len(scores)!=n//2500:
        raise ValueError("invalid-report-score-windows")
    for row in scores:
        if not isinstance(row,list) or len(row)!=17 or any(type(v) not in (float,int) or not math.isfinite(v) or not 0<=v<=1 for v in row):
            raise ValueError("invalid-report-score-values")
    if path.exists():
        raise ValueError("existing-report-preserved")
    import matplotlib
    matplotlib.use("Agg")
    from matplotlib import pyplot as plt
    from matplotlib.backends.backend_pdf import PdfPages
    from matplotlib.ticker import MultipleLocator
    import numpy as np
    navy="#163348"
    muted="#526a77"
    red="#a9313c"
    teal="#257b81"
    width_mm,height_mm=420,297
    size=(width_mm/25.4,height_mm/25.4)
    flat=[x["name"] for x in data["leads"] if all(v==x["samples"][0] for v in x["samples"])]
    def heading(fig,title,subtitle):
        fig.text(.055,.94,"PHOENIX   |   CARDIO REPORT",fontsize=13,color=teal,weight="bold")
        fig.text(.055,.885,title,fontsize=27,color=navy,weight="bold")
        fig.text(.055,.84,subtitle,fontsize=12,color=muted)
        fig.text(.055,.025,"SOLO APOYO A INVESTIGACIÓN • NO DIAGNÓSTICO CLÍNICO • Correlación profesional necesaria",fontsize=10,color=red,weight="bold")
    with path.open("xb") as handle, PdfPages(handle,metadata={"Title":"PHOENIX Cardio Report","Author":"PHOENIX Local","Subject":"Trazado real y puntuaciones preliminares ECG-FM"}) as pdf:
        fig=plt.figure(figsize=size,facecolor="#f5f8fa")
        try:
            heading(fig,"Informe electrocardiográfico","Registro digital original • Análisis local • 12 derivaciones")
            fig.text(.055,.765,f"{n/500:g} s     |     500 Hz     |     mV     |     {len(scores)} {'ventana' if len(scores)==1 else 'ventanas'} de 5 s",fontsize=19,color=navy,weight="bold")
            fig.text(.055,.705,"Calidad técnica: "+("derivaciones constantes: "+", ".join(flat) if flat else "sin canales totalmente constantes; artefactos no descartados"),fontsize=11,color=muted)
            fig.text(.055,.655,"Resultados de ECG-FM (mín.–máx. por ventana)",fontsize=15,color=navy,weight="bold")
            for i,label in enumerate(REPORT_LABELS_ES):
                col,row=divmod(i,9)
                x=.06+.45*col
                y=.60-.042*row
                vals=[r[i] for r in scores]
                fig.text(x,y,label,fontsize=11,color=navy)
                fig.text(x+.37,y,f"{min(vals):.3f} – {max(vals):.3f}",fontsize=11,color=teal,ha="right")
            fig.text(.055,.185,"Mediciones y localización: no determinadas en esta versión.",fontsize=15,color=navy,weight="bold")
            fig.text(.055,.15,"FC, PR, QRS, QT/QTc y eje requieren delineación validada. La categoría «infarto» no demuestra una oclusión ni su ubicación.",fontsize=11,color=muted)
            fig.text(.055,.115,"Las puntuaciones no son probabilidades clínicas calibradas. No se aplican umbrales diagnósticos; no descartan patología.",fontsize=11,color=muted)
            fig.text(.055,.077,"SHA-256 de señal: "+input_sha,fontsize=9,color=muted)
            pdf.savefig(fig)
        finally:
            plt.close(fig)
        for w,values in enumerate(scores):
            fig=plt.figure(figsize=size,facecolor="#ffffff")
            try:
                heading(fig,f"Trazado {w+1} / {len(scores)}",f"Ventana {w*5}–{(w+1)*5} s • 25 mm/s, escala vertical indicada por derivación")
                t=np.arange(2500)/500
                for i,lead in enumerate(data["leads"]):
                    col,row=divmod(i,6)
                    x_mm=23+col*138
                    y_mm=218-row*32
                    ax=fig.add_axes([x_mm/width_mm,y_mm/height_mm,125/width_mm,24/height_mm])
                    samples=np.asarray(lead["samples"][w*2500:(w+1)*2500],dtype=float)
                    bottom,top=float(np.min(samples)),float(np.max(samples))
                    center=(top+bottom)/2
                    gain=10.0 if top-bottom<=2.2 else min(10.0,22.0/(top-bottom))
                    span=24.0/gain
                    ax.plot(t,samples,color=navy,linewidth=.55)
                    ax.set_xlim(0,5)
                    ax.set_ylim(center-span/2,center+span/2)
                    ax.xaxis.set_major_locator(MultipleLocator(.2))
                    ax.xaxis.set_minor_locator(MultipleLocator(.04))
                    ax.yaxis.set_major_locator(MultipleLocator(5/gain))
                    ax.yaxis.set_minor_locator(MultipleLocator(1/gain))
                    ax.grid(which="major",color="#e2a0a7",linewidth=.5)
                    ax.grid(which="minor",color="#f3d6da",linewidth=.25)
                    ax.tick_params(axis="both",which="both",length=0,labelsize=6,pad=1)
                    ax.set_title(lead["name"]+f"  |  {gain:.2f} mm/mV",fontsize=9,color=navy,loc="left",pad=3)
                    for spine in ax.spines.values(): spine.set_color("#e2a0a7")
                fig.text(.735,.77,"Puntuaciones por ventana",fontsize=13,color=navy,weight="bold")
                for i,(label,value) in enumerate(zip(REPORT_LABELS_ES,values)):
                    y=.73-i*.032
                    fig.text(.735,y,label,fontsize=8.6,color=navy)
                    fig.text(.95,y,f"{value:.3f}",fontsize=9,color=teal,ha="right")
                fig.text(.735,.135,"Sin umbral diagnóstico validado.",fontsize=10,color=muted)
                fig.text(.735,.105,"Sin localización anatómica confirmada.",fontsize=10,color=muted)
                pdf.savefig(fig)
            finally:
                plt.close(fig)
    return {"medicalUse":"research-support-only","inputSha256":input_sha,
            "reportSha256":digest(path),"pages":1+len(scores),
            "leadCount":12,"durationSeconds":n//500,"bytes":path.stat().st_size}

def run_job(root,request):
    job_id=request.get("jobId")
    if not isinstance(job_id,str) or not re.fullmatch(r"[a-f0-9-]{36}",job_id):
        raise ValueError("invalid-job-id")
    job=(root/"jobs"/job_id).resolve(strict=True)
    if not job.is_relative_to(root/"jobs"):
        raise ValueError("unsafe-job")
    input_file=(job/"ecg-input.json").resolve(strict=True)
    if not input_file.is_relative_to(job) or input_file.stat().st_size>12*1024**2:
        raise ValueError("unsafe-ecg-input")
    data=json.loads(input_file.read_text(encoding="utf-8"))
    n=validate_source(data)
    output=job/"ecg-scores.json"
    if output.exists():
        raise ValueError("existing-output-preserved")
    start=time.monotonic()
    model=load_model(root,"cuda")
    scores=score(model,data,"cuda")
    del model
    report=render_cardio_report(data,scores,digest(input_file),job/"ecg-report.pdf")
    with output.open("x",encoding="utf-8") as f:
        json.dump({"medicalUse":"research-support-only","windowSeconds":5,"durationSeconds":n//500,
            "inputSha256":digest(input_file),"modelSha256":MODEL_SHA,"labelSha256":LABEL_SHA,
            "scores":scores,"report":report,"elapsedMs":round((time.monotonic()-start)*1000)},f,separators=(",",":"))

if __name__=="__main__":
    disable_external_network()
    try:
        root=Path(os.environ["PHOENIX_EXPERT_ROOT"]).resolve(strict=True)
        if sys.argv[1:]==["--cpu-smoke"]:
            # Numerical synthetic fixture only; not a clinical evaluation.
            model=load_model(root,"cpu")
            data={"sampleRateHz":500,"unit":"mV","leads":[{"name":lead,"samples":[math.sin(i/50+j) for i in range(2500)]} for j,lead in enumerate(LEADS)]}
            result=score(model,data,"cpu")
            print(json.dumps({"status":"cpu-forward-smoke","windows":len(result),"labels":len(result[0]),"parameters":sum(x.numel() for x in model.parameters())}))
        elif not sys.argv[1:]:
            raw=sys.stdin.read(8193)
            if len(raw)>8192: raise ValueError("request-too-large")
            run_job(root,json.loads(raw))
        else:
            raise ValueError("unsupported-argument")
    except Exception:
        # No source data, paths or model outputs in diagnostics.
        print("local-ecg-failed",file=sys.stderr)
        raise SystemExit(1)
