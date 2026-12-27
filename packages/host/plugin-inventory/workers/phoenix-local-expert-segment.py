"""Bounded local TotalSegmentator worker for PHOENIX Host-owned expert jobs.

Only installed high-resolution CT/MR models. No network downloads, telemetry,
patient identifiers in output receipts, or diagnosis. The Host must own the
process tree and its GPU lease. One conventional, geometry-validated DICOM series in a ZIP is also accepted.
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

WEIGHT_RECEIPT_SHA256 = "926b41143248d0b2ce8072abc8024df5d7889a50d0853f8d440cc49e4ca23e5e"
MAX_VOXELS = 256 * 1024 * 1024
DATASET_IDS = {"total": {291,292,293,294,295}, "total_mr": {850,851}}

def task_for(modality):
    if modality == "ct-volume":
        return "total"
    if modality == "mr-volume":
        return "total_mr"
    raise ValueError("unsupported-volume-modality")

def sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()

def inspect_volume(path):
    import nibabel as nib
    import numpy as np
    if path.name not in ("input.nii","input.nii.gz") or not path.is_file():
        raise ValueError("nifti-volume-required")
    image = nib.load(path)
    if len(image.shape) != 3 or min(image.shape) < 2 or math.prod(image.shape) > MAX_VOXELS:
        raise ValueError("invalid-volume-shape")
    if image.header.get_xyzt_units()[0] != "mm":
        raise ValueError("volume-needs-mm-spatial-units")
    if not np.isfinite(image.affine).all() or abs(np.linalg.det(image.affine[:3,:3])) < 1e-10:
        raise ValueError("invalid-volume-affine")
    return image

def convert_dicom_zip(source, modality, job):
    """One conventional single-frame CT/MR series; no extraction to supplied paths."""
    from io import BytesIO
    from zipfile import ZipFile
    import stat
    import nibabel as nib
    import numpy as np
    import pydicom
    from pydicom.uid import CTImageStorage, MRImageStorage
    from dicom2nifti.convert_dicom import dicom_array_to_nifti
    expected_modality = {"ct-volume":"CT","mr-volume":"MR"}[modality]
    expected_sop = CTImageStorage if expected_modality=="CT" else MRImageStorage
    datasets = []
    unique_sops, names = set(), set()
    identity = None
    orientation = spacing = dimensions = None
    positions = []
    total = 0
    with ZipFile(source) as archive:
        entries=archive.infolist()
        if not 4<=len(entries)<=4096:
            raise ValueError("dicom-archive-entry-count")
        for info in entries:
            name=info.filename.replace("\\","/")
            parts=name.rstrip("/").split("/")
            if name.startswith("/") or ":" in name or any(x in ("",".","..") for x in parts) or stat.S_ISLNK(info.external_attr>>16):
                raise ValueError("dicom-unsafe-archive-member")
            if info.is_dir():
                continue
            if name.casefold() in names or info.flag_bits&1 or not 132<=info.file_size<=32*1024**2:
                raise ValueError("dicom-invalid-archive-member")
            names.add(name.casefold())
            total+=info.file_size
            if total>768*1024**2 or len(datasets)>=2048:
                raise ValueError("dicom-archive-too-large")
            raw=archive.read(info)
            ds=pydicom.dcmread(BytesIO(raw),force=False)
            ids=tuple(str(ds.get(k,"")) for k in ("StudyInstanceUID","SeriesInstanceUID","FrameOfReferenceUID"))
            sop=str(ds.get("SOPInstanceUID",""))
            if (not all(ids) or not sop or sop in unique_sops or str(ds.get("Modality",""))!=expected_modality
                or ds.get("SOPClassUID")!=expected_sop or ds.file_meta.MediaStorageSOPInstanceUID!=sop
                or int(ds.get("NumberOfFrames",1))!=1 or ds.file_meta.TransferSyntaxUID.is_compressed
                or int(ds.get("SamplesPerPixel",0))!=1 or str(ds.get("PhotometricInterpretation","")) not in ("MONOCHROME1","MONOCHROME2")):
                raise ValueError("dicom-single-conventional-series-required")
            unique_sops.add(sop)
            orient=np.asarray(ds.ImageOrientationPatient,dtype=float)
            space=np.asarray(ds.PixelSpacing,dtype=float)
            position=np.asarray(ds.ImagePositionPatient,dtype=float)
            dims=(int(ds.Rows),int(ds.Columns))
            if (orient.shape!=(6,) or space.shape!=(2,) or position.shape!=(3,) or not np.isfinite(np.r_[orient,space,position]).all()
                or min(space)<=0 or min(dims)<2 or max(dims)>4096
                or int(ds.BitsAllocated) not in (8,16,32) or math.prod(dims)*(int(ds.BitsAllocated)//8)!=len(ds.PixelData)):
                raise ValueError("dicom-invalid-slice-geometry")
            if identity is None:
                identity,orientation,spacing,dimensions=ids,orient,space,dims
            elif ids!=identity or dims!=dimensions or not np.allclose(orient,orientation,rtol=0,atol=1e-5) or not np.allclose(space,spacing,rtol=0,atol=1e-5):
                raise ValueError("dicom-mixed-series-or-geometry")
            positions.append(position)
            datasets.append(ds)
    if len(datasets)<4 or math.prod(dimensions)*len(datasets)>MAX_VOXELS:
        raise ValueError("dicom-volume-size")
    row,col=orientation[:3],orientation[3:]
    if not np.allclose([np.linalg.norm(row),np.linalg.norm(col),np.dot(row,col)],[1,1,0],atol=1e-5):
        raise ValueError("dicom-invalid-orientation")
    normal=np.cross(row,col)
    ordered=sorted(zip(positions,datasets),key=lambda item:np.dot(normal,item[0]))
    positions=np.array([item[0] for item in ordered])
    steps=np.diff(positions,axis=0)
    if np.dot(steps[0],normal)<=1e-5 or not np.allclose(steps,steps[0],rtol=1e-3,atol=1e-3):
        raise ValueError("dicom-irregular-or-duplicate-slices")
    # Preserve source orientation and intensity. The installed converter validates
    # its own geometry too, and a separate affine/shape check prevents drops.
    output=job/"input.nii.gz"
    if output.exists():
        raise ValueError("existing-conversion-preserved")
    converted=dicom_array_to_nifti([item[1] for item in ordered],None,reorient_nifti=False)["NII"]
    if converted.shape!=(dimensions[1],dimensions[0],len(datasets)):
        raise ValueError("dicom-conversion-shape-mismatch")
    lps_to_ras=np.diag([-1.,-1.,1.])
    expected=np.eye(4)
    expected[:3,0]=lps_to_ras@(row*spacing[1])
    expected[:3,1]=lps_to_ras@(col*spacing[0])
    expected[:3,2]=lps_to_ras@steps[0]
    expected[:3,3]=lps_to_ras@positions[0]
    if not np.allclose(converted.affine,expected,rtol=1e-4,atol=1e-3):
        raise ValueError("dicom-conversion-affine-mismatch")
    converted.header.set_xyzt_units("mm")
    # Do not retain identifiers in the derivative volume header.
    converted.header["descrip"]=b"PHOENIX local converted series"
    converted.header["aux_file"]=b""
    converted.header.extensions.clear()
    nib.save(converted,output)
    inspect_volume(output)
    return output

def validate_mask(reference, mask):
    import numpy as np
    if reference.shape != mask.shape or not np.allclose(reference.affine, mask.affine, rtol=1e-5, atol=1e-4):
        raise ValueError("mask-geometry-mismatch")
    values = np.asanyarray(mask.dataobj)
    if not np.issubdtype(values.dtype, np.integer) or values.min() < 0:
        raise ValueError("mask-invalid-label-type")
    nonzero = int(np.count_nonzero(values))
    if nonzero == 0:
        raise ValueError("mask-empty")
    return nonzero

def verify_local_weights(models, task):
    receipt = models/"extraction-receipt.json"
    if sha256(receipt) != WEIGHT_RECEIPT_SHA256:
        raise ValueError("weight-receipt-integrity")
    data = json.loads(receipt.read_text(encoding="utf-8"))
    seen = set()
    checkpoints = []
    for dataset in data["datasets"]:
        match = re.match(r"Dataset(\d+)_",dataset["archive"])
        if not match:
            raise ValueError("invalid-dataset-identity")
        dataset_id = int(match.group(1))
        if dataset_id not in DATASET_IDS[task]:
            continue
        seen.add(dataset_id)
        for asset in dataset["files"]:
            path = (models/asset["relative"]).resolve(strict=True)
            if not path.is_relative_to(models) or path.stat().st_size != asset["bytes"] or sha256(path) != asset["sha256"]:
                raise ValueError("weight-file-integrity")
            if path.name == "checkpoint_final.pth":
                checkpoints.append(path)
    if seen != DATASET_IDS[task] or len(checkpoints) != len(DATASET_IDS[task]):
        raise ValueError("missing-qualified-weight-set")
    config = json.loads((models/"config.json").read_text(encoding="utf-8"))
    if config.get("send_usage_stats") is not False:
        raise ValueError("local-telemetry-must-be-disabled")
    return checkpoints

def restrict_python_network():
    """Defense in depth: block remote Python sockets and DNS inside this worker.
    Keep Windows multiprocessing's own loopback/named pipes usable.
    """
    original_connect = socket.socket.connect
    original_connect_ex = socket.socket.connect_ex
    original_gai = socket.getaddrinfo
    def local_address(sock, address):
        if sock.family in (socket.AF_INET,socket.AF_INET6):
            if not isinstance(address,tuple) or address[0] not in ("127.0.0.1","::1","localhost"):
                raise OSError("expert-external-network-disabled")
    def guarded_connect(sock,address):
        local_address(sock,address)
        return original_connect(sock,address)
    def guarded_connect_ex(sock,address):
        local_address(sock,address)
        return original_connect_ex(sock,address)
    def guarded_gai(host,*args,**kwargs):
        if host not in (None,"127.0.0.1","::1","localhost"):
            raise OSError("expert-external-dns-disabled")
        return original_gai(host,*args,**kwargs)
    socket.socket.connect = guarded_connect
    socket.socket.connect_ex = guarded_connect_ex
    socket.getaddrinfo = guarded_gai

def numeric_checkpoint_globals(checkpoints, torch, np):
    # The seven exact publisher checkpoint files were statically inspected.
    # Never relax weights_only; admit only their NumPy scalar/dtype metadata.
    approved = {"numpy.core.multiarray.scalar", "numpy.dtype"}
    for path in checkpoints:
        if not set(torch.serialization.get_unsafe_globals_in_checkpoint(path)).issubset(approved):
            raise ValueError("unexpected-checkpoint-global")
    return [(np._core.multiarray.scalar, "numpy.core.multiarray.scalar"), np.dtype,
            type(np.dtype("float64")), type(np.dtype("float32")),
            type(np.dtype("int64")), type(np.dtype("int32"))]
def run_job(request):
    os.environ["TORCH_FORCE_WEIGHTS_ONLY_LOAD"] = "1"
    import nibabel as nib
    import numpy as np
    import torch
    import importlib.metadata
    from totalsegmentator.python_api import totalsegmentator
    if importlib.metadata.version("TotalSegmentator") != "2.18.0" or importlib.metadata.version("nnunetv2") != "2.9.2" or torch.__version__ != "2.11.0+cu128":
        raise ValueError("runtime-version-mismatch")
    root = Path(os.environ["PHOENIX_EXPERT_ROOT"]).resolve(strict=True)
    models = (root/"TotalSegmentator"/"models").resolve(strict=True)
    if not models.is_relative_to(root):
        raise ValueError("unsafe-weight-root")
    os.environ["TOTALSEG_HOME_DIR"] = str(models)
    os.environ["TOTALSEG_WEIGHTS_PATH"] = str(models/"nnunet"/"results")
    job_id = request.get("jobId")
    if not isinstance(job_id,str) or not re.fullmatch(r"[a-f0-9-]{36}",job_id):
        raise ValueError("invalid-job-id")
    job = (root/"jobs"/job_id).resolve(strict=True)
    if not job.is_relative_to(root/"jobs"):
        raise ValueError("unsafe-job-root")
    task = task_for(request.get("modality"))
    candidates = [p.resolve(strict=True) for p in (job/"input.nii",job/"input.nii.gz",job/"input.zip") if p.exists()]
    if len(candidates)!=1 or not candidates[0].is_relative_to(job):
        raise ValueError("one-authorized-volume-required")
    source = candidates[0]
    input_hash = sha256(source)
    converted = convert_dicom_zip(source,request.get("modality"),job) if source.name=="input.zip" else source
    conversion_hash = sha256(converted)
    volume = inspect_volume(converted)
    # Bound the allocation by shape first. Reject non-finite input without fabricating data.
    values = np.asanyarray(volume.dataobj)
    if not np.isfinite(values).all():
        raise ValueError("volume-nonfinite")
    del values
    checkpoints = verify_local_weights(models,task)
    if not torch.cuda.is_available():
        raise ValueError("qualified-gpu-required")
    mask_path = job/"mask.nii.gz"
    partial = job/"mask.partial.nii.gz"
    receipt = job/"receipt.json"
    if mask_path.exists() or partial.exists() or receipt.exists():
        raise ValueError("existing-output-preserved")
    start = time.monotonic()
    with torch.serialization.safe_globals(numeric_checkpoint_globals(checkpoints, torch, np)):
        mask = totalsegmentator(volume,output=None,ml=True,task=task,fast=False,fastest=False,
            nr_thr_resamp=1,nr_thr_saving=1,device="gpu",statistics=False,preview=False,quiet=True)
    nonzero = validate_mask(volume,mask)
    nib.save(mask,partial)
    validate_mask(volume,nib.load(partial))
    output_sha = sha256(partial)
    os.rename(partial,mask_path)
    result = {"status":"succeeded","medicalUse":"research-support-only","task":task,
        "internalResolutionMm":1.5,"output":"mask.nii.gz","outputSha256":output_sha,
        "inputSha256":input_hash,"inputFormat":"dicom-zip" if source.name=="input.zip" else "nifti",
        "convertedSha256":conversion_hash,"shape":list(volume.shape),"nonzeroVoxels":nonzero,
        "elapsedMs":round((time.monotonic()-start)*1000)}
    with receipt.open("x",encoding="utf-8") as file:
        json.dump(result,file,separators=(",",":"))

if __name__ in ("__main__","__mp_main__"):
    restrict_python_network()
if __name__ == "__main__":
    # Do not print tracebacks/paths from licensed or patient-derived inputs.
    try:
        raw=sys.stdin.read(8193)
        if len(raw)>8192: raise ValueError("request-too-large")
        run_job(json.loads(raw))
    except Exception:
        print("local-segmentation-failed",file=sys.stderr)
        raise SystemExit(1)
