"""Research visual report for the original ECG image; never digitizes missing samples."""
import hashlib
import textwrap
from pathlib import Path

REVISION="3b497b425ade2717f76ba0b14202823b83668011"
MAX_PIXELS=20_000_000
MAX_BYTES=20*1024*1024

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def render_ecg_image_report(image_path,report_path,source_sha,receipt):
    from PIL import Image
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.backends.backend_pdf import PdfPages
    image_path=Path(image_path);report_path=Path(report_path)
    if not image_path.is_file() or image_path.stat().st_size>MAX_BYTES or sha(image_path)!=source_sha:
        raise ValueError("ecg-image-source-mismatch")
    if report_path.exists():
        raise ValueError("existing-output-preserved")
    with Image.open(image_path) as original:
        if original.format not in ("PNG","JPEG","WEBP"):
            raise ValueError("ecg-image-format")
        w,h=original.size
        if w<=0 or h<=0 or w*h>MAX_PIXELS:raise ValueError("ecg-image-pixel-budget")
        image=original.convert("RGB")
    ran=False;text=""
    if receipt is not None:
        if not isinstance(receipt,dict) or receipt.get("backend")!="PULSE-7B" or receipt.get("revision")!=REVISION or receipt.get("status")!="succeeded" or receipt.get("inputSha256")!=source_sha:
            raise ValueError("ecg-image-unverified-specialist-receipt")
        text=receipt.get("qualitativeText")
        if not isinstance(text,str) or not text.strip() or len(text)>4000 or hashlib.sha256(text.encode()).hexdigest()!=receipt.get("outputSha256"):
            raise ValueError("ecg-image-unverified-specialist-output")
        ran=True
    # Conservative resolution floor, not proof of image quality or clinical adequacy.
    low_res=w<1000 or h<500
    # A high pixel count alone does not establish that a trace exists.
    gray=image.convert("L")
    lo,hi=gray.getextrema()
    no_contrast=(hi-lo)<16
    include=ran and not low_res and not no_contrast
    status="insufficient-image-resolution" if low_res else ("insufficient-image-content" if no_contrast and ran else ("research-only" if ran else "specialist-not-executed"))
    navy="#163348";teal="#257b81";muted="#526a77";red="#a9313c"
    def heading(fig,title,subtitle):
        fig.text(.055,.94,"PHOENIX  |  CARDIO REPORT",fontsize=13,color=teal,weight="bold")
        fig.text(.055,.88,title,fontsize=27,color=navy,weight="bold")
        fig.text(.055,.835,subtitle,fontsize=12,color=muted)
        fig.text(.055,.027,"SOLO APOYO A INVESTIGACIÓN  |  NO DIAGNÓSTICO CLÍNICO  |  Revisión profesional necesaria",fontsize=10,color=red,weight="bold")
    pages=1
    with report_path.open("xb") as handle,PdfPages(handle,metadata={"Title":"PHOENIX Cardio Report - Imagen ECG","Author":"PHOENIX Local"}) as pdf:
        fig=plt.figure(figsize=(420/25.4,297/25.4),facecolor="#f5f8fa")
        try:
            heading(fig,"Informe electrocardiográfico visual","Imagen original del ECG  |  Sin reconstrucción ficticia del trazado")
            fig.text(.055,.76,f"{w} × {h} píxeles",fontsize=18,color=navy,weight="bold")
            fig.text(.36,.77,"Especialista visual: "+("PULSE-7B ejecutado" if ran else "no ejecutado"),fontsize=14,color=teal if ran else muted,weight="bold")
            fig.text(.055,.715,"Señal digital, frecuencia de muestreo y calibración: no confirmadas.",fontsize=11,color=muted)
            ax=fig.add_axes([.055,.29,.89,.40]);ax.imshow(image,interpolation="nearest");ax.set_axis_off()
            fig.text(.055,.247,"Estado de evidencia: "+("resolución limitada; se omiten observaciones no verificables." if low_res else ("imagen sin contraste suficiente; se omiten observaciones." if no_contrast and ran else ("observaciones de un modelo de investigación, no diagnóstico." if ran else "especialista no ejecutado; no se generan hallazgos."))),fontsize=13,color=red if low_res else navy,weight="bold")
            fig.text(.055,.195,"FC, PR, QRS, QT/QTc y eje: no medidos.  Localización anatómica: no determinada.",fontsize=12,color=navy)
            fig.text(.055,.145,"Un trazado raster no acredita simultaneidad ni permite recuperar muestras ausentes.",fontsize=11,color=muted)
            fig.text(.055,.095,"SHA-256 de la imagen original: "+source_sha,fontsize=9,color=muted)
            pdf.savefig(fig)
        finally:plt.close(fig)
        if include:
            # Explicitly separate unverified output from source evidence; do not make it look like measurements.
            lines=textwrap.wrap(text,width=108,replace_whitespace=True,break_long_words=True)
            for start in range(0,len(lines),22):
                fig=plt.figure(figsize=(420/25.4,297/25.4),facecolor="#ffffff")
                try:
                    heading(fig,"Observaciones del modelo visual","PULSE-7B  |  Texto de investigación no verificado clínicamente")
                    for i,line in enumerate(lines[start:start+22]):
                        fig.text(.055,.765-i*.030,line,fontsize=11,color=navy,parse_math=False)
                    pdf.savefig(fig);pages+=1
                finally:plt.close(fig)
    return {"medicalUse":"research-support-only","sourceSha256":source_sha,"reportSha256":sha(report_path),
            "bytes":report_path.stat().st_size,"pages":pages,"resolution":[w,h],"status":status,
            "specialistExecuted":ran,"contrastRange":hi-lo,"modelObservationsIncluded":include,"measurements":None,"anatomicalLocalization":None}

if __name__=="__main__":
    import os,json,re,sys
    try:
        root=Path(os.environ["PHOENIX_EXPERT_ROOT"]).resolve(strict=True)
        raw=sys.stdin.read(8193)
        if len(raw)>8192:raise ValueError("invalid-request")
        job_id=json.loads(raw).get("jobId")
        if not isinstance(job_id,str) or not re.fullmatch(r"[a-f0-9-]{36}",job_id):raise ValueError("invalid-job-id")
        job=(root/"jobs"/job_id).resolve(strict=True)
        if not job.is_relative_to(root/"jobs"):raise ValueError("unsafe-job")
        image=(job/"ecg-image.bin").resolve(strict=True)
        receipt=(job/"image-inference.json").resolve(strict=True)
        if not image.is_relative_to(job) or not receipt.is_relative_to(job) or receipt.stat().st_size>16000:raise ValueError("unsafe-input")
        info=json.loads(receipt.read_text(encoding="utf-8"))
        result=render_ecg_image_report(image,job/"ecg-image-report.pdf",info.get("inputSha256"),info)
        with (job/"image-report-receipt.json").open("x",encoding="utf-8") as f:json.dump(result,f,separators=(",",":"))
    except Exception:
        print("local-ecg-image-report-failed",file=sys.stderr)
        raise SystemExit(1)
