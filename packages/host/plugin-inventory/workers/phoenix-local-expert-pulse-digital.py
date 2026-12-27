"""PULSE research chart adapter. No signal synthesis or clinical measurements."""
import hashlib,json,math,os,re,sys,textwrap
from pathlib import Path
LEADS=("I","II","III","aVR","aVL","aVF","V1","V2","V3","V4","V5","V6")
REVISION="3b497b425ade2717f76ba0b14202823b83668011"
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def write_json(p,v):
    with p.open("x",encoding="utf-8") as f:json.dump(v,f,separators=(",",":"))
def source(job):
    p=(job/"digital.json").resolve(strict=True)
    if not p.is_relative_to(job) or p.stat().st_size>16*1024**2:raise ValueError("source")
    d=json.loads(p.read_text(encoding="utf-8"))
    seconds=d.get("seconds")
    if d.get("sampleRateHz")!=500 or d.get("unit")!="mV" or type(seconds)!=int or not 5<=seconds<=60 or seconds%5:raise ValueError("sampling")
    leads=d.get("leads")
    if not isinstance(leads,list) or tuple(l.get("name") for l in leads)!=LEADS:raise ValueError("leads")
    for l in leads:
        s=l.get("samples")
        if not isinstance(s,list) or len(s)!=seconds*500 or any(type(x) not in (int,float) or not math.isfinite(x) or abs(x)>100 for x in s):raise ValueError("samples")
    if all(len(set(l["samples"]))==1 for l in leads):raise ValueError("flat")
    return d,sha(p)
def chart(job,d,source_hash):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np
    items=[]
    for idx in range(d["seconds"]//5):
        a=idx*2500;b=a+2500
        fig,axes=plt.subplots(6,2,figsize=(16,10),sharex=True)
        try:
            fig.subplots_adjust(left=.075,right=.97,top=.90,bottom=.07,hspace=.48,wspace=.22)
            fig.suptitle(f"PHOENIX | ECG digital original | {5*idx}–{5*(idx+1)} s | 500 Hz | mV",fontsize=20,color="#163348")
            # Uniform voltage axis for all leads in each window; no clipping.
            limit=max(1.5,math.ceil(max(abs(x) for l in d["leads"] for x in l["samples"][a:b])*2)/2)
            t=np.arange(2500)/500
            for j,l in enumerate(d["leads"]):
                ax=axes[j%6,j//6]
                ax.plot(t,l["samples"][a:b],color="#152536",linewidth=.85)
                ax.set_title(l["name"],loc="left",fontsize=10,weight="bold")
                ax.set_xlim(0,5);ax.set_ylim(-limit,limit)
                ax.set_xticks(np.arange(0,5.01,.2),minor=True)
                ax.grid(which="major",color="#dcc2c5",linewidth=.5);ax.grid(which="minor",axis="x",color="#efe0e0",linewidth=.3)
                ax.set_ylabel("mV",fontsize=7);ax.tick_params(labelsize=7)
            fig.text(.075,.025,"Ejes de tiempo y voltaje explícitos. Todas las derivaciones simultáneas. Solo investigación.",color="#526a77")
            p=job/f"window-{idx+1}.png"
            with p.open("xb") as f:fig.savefig(f,format="png",dpi=140)
            items.append({"index":idx+1,"startSeconds":5*idx,"endSeconds":5*(idx+1),"sha256":sha(p),"bytes":p.stat().st_size})
        finally:plt.close(fig)
    write_json(job/"charts.json",{"sourceSha256":source_hash,"windows":items})
def report(job,d,source_hash):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.backends.backend_pdf import PdfPages
    from PIL import Image
    charts=json.loads((job/"charts.json").read_text(encoding="utf-8"))
    inference=json.loads((job/"pulse-results.json").read_text(encoding="utf-8"))
    if charts.get("sourceSha256")!=source_hash or inference.get("sourceSha256")!=source_hash or inference.get("revision")!=REVISION or inference.get("backend")!="PULSE-7B":raise ValueError("receipt")
    items=charts["windows"];observations=inference["windows"]
    if len(items)!=d["seconds"]//5 or len(observations)!=len(items):raise ValueError("coverage")
    out=job/"pulse-digital-report.pdf"
    pages=0
    with out.open("xb") as stream,PdfPages(stream,metadata={"Title":"PHOENIX Cardio Report - ECG digital","Author":"PHOENIX Local"}) as pdf:
        for i,(item,obs) in enumerate(zip(items,observations)):
            trace=job/f"window-{i+1}.png"
            s=sha(trace)
            text=obs.get("qualitativeText")
            if item["index"]!=i+1 or s!=item["sha256"] or s!=obs.get("inputSha256") or not isinstance(text,str) or not text.strip() or len(text)>4000 or hashlib.sha256(text.encode()).hexdigest()!=obs.get("outputSha256"):raise ValueError("window evidence")
            fig=plt.figure(figsize=(16.54,11.69),facecolor="#f5f8fa")
            try:
                fig.text(.055,.945,"PHOENIX | CARDIO REPORT",fontsize=15,color="#257b81",weight="bold")
                fig.text(.055,.89,f"Trazado original: {5*i}–{5*(i+1)} segundos",fontsize=24,color="#163348",weight="bold")
                ax=fig.add_axes([.045,.12,.91,.72])
                with Image.open(trace) as im:ax.imshow(im.convert("RGB"))
                ax.set_axis_off()
                fig.text(.055,.075,"12 derivaciones | 500 Hz | mV | Sin mediciones clínicas automatizadas",fontsize=12,color="#163348")
                fig.text(.055,.035,"Solo apoyo a investigación. No diagnóstico clínico ni localización anatómica confirmada.",fontsize=12,color="#a9313c")
                pdf.savefig(fig);pages+=1
            finally:plt.close(fig)
            lines=textwrap.wrap(text,width=106,replace_whitespace=True,break_long_words=True)
            for start in range(0,len(lines),23):
                fig=plt.figure(figsize=(16.54,11.69),facecolor="#fff")
                try:
                    fig.text(.055,.945,"PHOENIX | CARDIO REPORT",fontsize=15,color="#257b81",weight="bold")
                    fig.text(.055,.885,f"Observaciones PULSE-7B | {5*i}–{5*(i+1)} s",fontsize=23,color="#163348",weight="bold")
                    fig.text(.055,.83,"Texto de investigación no verificado clínicamente; no sustituye revisión profesional.",fontsize=13,color="#a9313c")
                    for j,line in enumerate(lines[start:start+23]):fig.text(.055,.77-j*.028,line,fontsize=12,color="#163348",parse_math=False)
                    fig.text(.055,.035,"SHA-256 señal normalizada: "+source_hash,fontsize=9,color="#526a77")
                    pdf.savefig(fig);pages+=1
                finally:plt.close(fig)
    write_json(job/"pulse-digital-receipt.json",{"sourceSha256":source_hash,"reportSha256":sha(out),"bytes":out.stat().st_size,"pages":pages,"windows":len(items),"medicalUse":"research-support-only","specialistExecuted":True,"measurements":None,"anatomicalLocalization":None})
if __name__=="__main__":
    try:
        root=Path(os.environ["PHOENIX_EXPERT_ROOT"]).resolve(strict=True)
        req=json.loads(sys.stdin.read(8193))
        if not re.fullmatch(r"[a-f0-9-]{36}",req.get("jobId","")):raise ValueError("job")
        job=(root/"jobs"/req["jobId"]).resolve(strict=True)
        if not job.is_relative_to(root/"jobs"):raise ValueError("job")
        d,h=source(job)
        if req.get("mode")=="chart":chart(job,d,h)
        elif req.get("mode")=="report":report(job,d,h)
        else:raise ValueError("mode")
    except Exception:
        print("pulse-digital-adapter-failed",file=sys.stderr)
        raise SystemExit(1)