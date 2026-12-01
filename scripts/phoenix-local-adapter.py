#!/usr/bin/env python3
"""Evaluate and promote an exact GGUF LoRA on the actual llama-server runtime.

Only an explicit owner invocation can promote. Uses public/reviewed held-out
contract cases, tests both the base and candidate in separate loopback servers,
and never edits the base checkpoint or automatically downloads a conversion.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import time
import urllib.request

spec = importlib.util.spec_from_file_location(
    "phoenix_learning", Path(__file__).with_name("phoenix-local-learning.py"))
learning = importlib.util.module_from_spec(spec)
spec.loader.exec_module(learning)


def fingerprint(path):
    stat = path.stat()
    return {"size": stat.st_size, "mtimeMs": int(stat.st_mtime_ns / 1_000_000)}


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(4 * 1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def gguf(path):
    with path.open("rb") as handle:
        if handle.read(4) != b"GGUF":
            raise ValueError("Expected GGUF file")


def request(url, body=None, timeout=120):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data,
                                 headers={"Content-Type": "application/json"})
    # Never send the evaluation data through a system HTTP proxy.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(req, timeout=timeout) as response:
        return json.loads(response.read(2 * 1024 * 1024))


def evaluate(server, model, adapter, rows, context, threads=None):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    base = f"http://127.0.0.1:{port}"
    command = [str(server), "--model", str(model), "--host", "127.0.0.1",
               "--port", str(port), "--ctx-size", str(context), "--parallel", "1",
               "--n-gpu-layers", "0"]
    if threads is not None:
        command += ["--threads", str(threads), "--threads-batch", str(threads)]
    if adapter:
        command += ["--lora", str(adapter)]
    process = subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise ValueError("llama-server stopped during admission")
            try:
                if request(base + "/health", timeout=2).get("status") == "ok":
                    break
            except (OSError, ValueError):
                pass
            time.sleep(0.5)
        else:
            raise ValueError("llama-server not healthy")
        passed = 0
        seconds = 0.0
        output_tokens = 0
        for prompt, expected in rows:
            started = time.monotonic()
            result = request(base + "/v1/chat/completions", {
                "messages": [{"role": "user", "content": prompt}],
                "temperature": 0, "max_tokens": 384, "stream": False,
                "seed": 42,
            })
            seconds += time.monotonic() - started
            actual = result["choices"][0]["message"]["content"]
            passed += int(learning.contract_fields(actual) == learning.contract_fields(expected))
            usage = result.get("usage", {}).get("completion_tokens")
            if isinstance(usage, int) and usage >= 0:
                output_tokens += usage
        return {"passed": passed, "cases": len(rows), "seconds": seconds,
                "reportedOutputTokens": output_tokens}
    finally:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def eligible(base, candidate):
    return (base["cases"] >= 8 and candidate["cases"] == base["cases"]
            and candidate["passed"] > base["passed"]
            and candidate["passed"] / candidate["cases"] >= 0.75
            and candidate["seconds"] <= base["seconds"] * 1.5)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    promote = commands.add_parser("evaluate-promote")
    for key in ("server", "model", "adapter", "eval"):
        promote.add_argument("--" + key, type=Path, required=True)
    promote.add_argument("--model-id", required=True)
    promote.add_argument("--reviewed-data", action="store_true", required=True)
    promote.add_argument("--context", type=int, default=2048)
    tune = commands.add_parser("tune")
    for key in ("server", "model", "eval"):
        tune.add_argument("--" + key, type=Path, required=True)
    tune.add_argument("--model-id", required=True)
    tune.add_argument("--reviewed-data", action="store_true", required=True)
    tune.add_argument("--context", type=int, default=2048)
    rollback = commands.add_parser("rollback")
    rollback.add_argument("--model-id", required=True)
    args = parser.parse_args()
    import re
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,100}", args.model_id):
        raise ValueError("Invalid managed model ID")
    root = learning.learning_home() / "adapters"
    pointer = root / (args.model_id + ".json")
    if args.command == "rollback":
        learning.write_json(pointer, {"enabled": False, "at": int(time.time() * 1000)})
        return
    if not 1024 <= args.context <= 8192:
        raise ValueError("Context outside evaluation bounds")
    if args.command == "tune":
        model, server = args.model.resolve(), args.server.resolve()
        gguf(model)
        if not server.is_file():
            raise ValueError("Local executable required")
        rows, _ = learning.read_examples(args.eval)
        cases = learning.contract_cases(rows, 8)
        if len(cases) < 8:
            raise ValueError("At least eight held-out contracts required")
        cpus = os.cpu_count() or 1
        baseline_threads = min(16, max(1, cpus - 1), max(1, cpus // 2))
        options = sorted({baseline_threads, min(16, max(1, cpus - 1)), max(1, baseline_threads // 2)})
        before = fingerprint(model)
        base = evaluate(server, model, None, cases, args.context, baseline_threads)
        trials = []
        for threads in options:
            if threads == baseline_threads:
                continue
            first = evaluate(server, model, None, cases, args.context, threads)
            second = evaluate(server, model, None, cases, args.context, threads)
            if first["passed"] >= base["passed"] and second["passed"] >= base["passed"]:
                trials.append((max(first["seconds"], second["seconds"]), threads, first, second))
        winner = min(trials, default=None, key=lambda row: row[0])
        if fingerprint(model) != before:
            raise ValueError("Model changed during tuning")
        promoted = bool(winner and winner[0] <= base["seconds"] * 0.9)
        receipt = {"enabled": promoted, "at": int(time.time() * 1000),
                   "modelId": args.model_id, "model": str(model), "baseFingerprint": before,
                   "logicalCpus": cpus, "baseThreads": baseline_threads, "base": base}
        if winner:
            receipt.update({"threads": winner[1], "first": winner[2], "second": winner[3]})
        destination = learning.learning_home() / "tuning" / (args.model_id + ".json")
        learning.write_json(destination, receipt)
        print(json.dumps({"promoted": promoted, "threads": winner[1] if winner else None}))
        return
    model, adapter, server = (args.model.resolve(), args.adapter.resolve(), args.server.resolve())
    if model == adapter or not server.is_file():
        raise ValueError("Independent base, adapter and executable required")
    gguf(model)
    gguf(adapter)
    rows, _ = learning.read_examples(args.eval)
    cases = learning.contract_cases(rows, 16)
    if len(cases) < 8:
        raise ValueError("At least eight structured held-out cases required")
    before = fingerprint(model)
    adapter_before = fingerprint(adapter)
    base = evaluate(server, model, None, cases, args.context)
    candidate = evaluate(server, model, adapter, cases, args.context)
    if fingerprint(model) != before or fingerprint(adapter) != adapter_before:
        raise ValueError("Model or adapter changed during evaluation")
    receipt = {"enabled": eligible(base, candidate), "at": int(time.time() * 1000),
               "modelId": args.model_id, "model": str(model), "adapter": str(adapter),
               "baseFingerprint": before, "adapterFingerprint": adapter_before,
               "baseSha256": sha256(model), "adapterSha256": sha256(adapter),
               "base": base, "candidate": candidate}
    if fingerprint(model) != before or fingerprint(adapter) != adapter_before:
        raise ValueError("Model or adapter changed during fingerprinting")
    learning.write_json(root / (args.model_id + ".evaluation.json"), receipt)
    if receipt["enabled"]:
        learning.write_json(pointer, receipt)
    print(json.dumps({"promoted": receipt["enabled"], "base": base, "candidate": candidate}))


if __name__ == "__main__":
    main()
