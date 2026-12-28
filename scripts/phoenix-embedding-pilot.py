"""Offline, CPU-only low-rank Swift token embedding pilot for tool retrieval.

Usage: python scripts/phoenix-embedding-pilot.py MODEL.gguf tokenizer.json ACADEMY NEW_OUTPUT
Tested with torch 2.11, gguf 0.19, tokenizers 0.22.2, numpy and the Swift
tokenizer-compat/tokenizer.json. ACADEMY is the local-learning academy output.

This never modifies or serves a GGUF. Optimize E + (E @ A) @ B with a
contrastive objective. Select by validation only and score unseen descriptions
against all published tool names. No permissions or executable calls involved.
"""
import hashlib
import json
import sys
from pathlib import Path

import gguf
import numpy as np
import torch
from tokenizers import Tokenizer
from torch.nn import functional as F


def contracts(path):
    rows = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        row = json.loads(line)
        if not row["prompt"].startswith("Describe the published PHOENIX tool contract for "):
            continue
        data = json.loads(row["completion"].splitlines()[0])
        name = data["tool"]
        if name in rows or not data["description"].strip():
            raise ValueError("Incomplete or duplicate tool contract")
        rows[name] = data["description"].replace(name, " ").strip()
    if not rows:
        raise ValueError("Empty split")
    return rows


def main(model, tokenizer, academy, out):
    torch.set_num_threads(2)
    torch.manual_seed(716)
    tok = Tokenizer.from_file(str(tokenizer))
    reader = gguf.GGUFReader(str(model))
    weights = next(t for t in reader.tensors if t.name == "token_embd.weight")
    if weights.tensor_type.name != "BF16" or weights.data.ndim != 2:
        raise ValueError("Expected BF16 GGUF token embeddings")
    vocab = reader.fields["tokenizer.ggml.tokens"]
    splits = [contracts(academy / (key + ".jsonl")) for key in ("train", "validation", "eval")]
    names = [name for part in splits for name in part]
    if len(set(names)) != len(names):
        raise ValueError("Split contamination")
    groups = list(np.cumsum([0] + [len(part) for part in splits]))
    texts = [part[name] for part in splits for name in part] + [name.replace("_", " ") for name in names]
    ids = [enc.ids for enc in tok.encode_batch(texts, add_special_tokens=False)]
    if not all(ids):
        raise ValueError("Empty encoding")
    unique = sorted({i for seq in ids for i in seq})
    for i in unique:
        if tok.id_to_token(i) != bytes(vocab.parts[vocab.data[i]]).decode():
            raise ValueError(f"Token mismatch at {i}")
    # Mean pooling commutes with the linear update. Read only used rows.
    emb = weights.data.view(np.uint16).reshape(int(weights.shape[1]), int(weights.shape[0]))
    pooled = torch.stack([torch.from_numpy(emb[seq].copy()).view(torch.bfloat16).float().mean(0) for seq in ids])
    if not torch.isfinite(pooled).all():
        raise ValueError("Invalid vectors")
    queries, labels = pooled.chunk(2)
    width = pooled.size(1)
    left = torch.nn.Parameter(torch.randn(width, 16) / width ** 0.5)
    right = torch.nn.Parameter(torch.zeros(16, width))
    opt = torch.optim.AdamW([left, right], lr=0.002)
    train = slice(0, groups[1])
    valid = slice(groups[1], groups[2])
    test = slice(groups[2], groups[3])

    def scores(rows, candidates):
        def encode(x):
            return F.normalize(x + x @ left @ right)
        return encode(queries[rows]) @ encode(labels[candidates]).T

    @torch.no_grad()
    def measure(rows, end):
        s = scores(rows, slice(0, end))
        target = torch.arange(rows.start, rows.stop)
        rank = (s >= s[torch.arange(len(target)), target, None]).sum(1)
        return dict(top1=int((rank == 1).sum()), top5=int((rank <= 5).sum()),
                    n=len(target), mrr=float(rank.float().reciprocal().mean()))

    best = measure(valid, valid.stop)
    initial = best.copy()
    selected = None
    losses = []
    for step in range(60):
        opt.zero_grad()
        sim = scores(train, train) / 0.05
        target = torch.arange(train.stop)
        loss = (F.cross_entropy(sim, target) + F.cross_entropy(sim.T, target)) / 2
        if not torch.isfinite(loss):
            raise ValueError("Training diverged")
        losses.append(float(loss.detach()))
        loss.backward()
        opt.step()
        val = measure(valid, valid.stop)
        if val["mrr"] > best["mrr"]:
            best = val
            selected = (step + 1, left.detach().clone(), right.detach().clone())
    out.mkdir(parents=True, exist_ok=False)
    with torch.no_grad():
        right.zero_()
        base = measure(test, test.stop)
        if selected:
            step, a, b = selected
            np.savez(out / "candidate.npz", A=a.numpy(), B=b.numpy())
            with np.load(out / "candidate.npz", allow_pickle=False) as checkpoint:
                left.copy_(torch.from_numpy(checkpoint["A"]))
                right.copy_(torch.from_numpy(checkpoint["B"]))
            if measure(valid, valid.stop) != best:
                raise ValueError("Reloaded adapter failed to reproduce validation")
        final = measure(test, test.stop)
    report = dict(model=model.name, embeddingSha256=hashlib.sha256(emb).hexdigest(),
                  train=int(train.stop), checkedTokenIds=len(unique),
                  selectedStep=selected[0] if selected else 0, validationBefore=initial,
                  validationAfter=best, evaluationBefore=base, evaluationAfter=final,
                  lossStart=losses[0], lossEnd=losses[-1], deployed=False,
                  digests={p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                           for p in [tokenizer, *academy.glob("*.jsonl"), *out.glob("*.npz")]})
    (out / "metrics.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report)[:550])


if __name__ == "__main__":
    main(*map(Path, sys.argv[1:]))
