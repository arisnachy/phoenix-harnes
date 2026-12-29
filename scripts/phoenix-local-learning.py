#!/usr/bin/env python3
"""Owner-launched, offline PHOENIX Academy and local adapter training.

Uses only the public generated tool catalog or explicitly reviewed JSONL.
No conversation export, downloads, automatic adapter activation or base-weight
mutation. QLoRA requires an installed compatible torch/transformers/peft/
bitsandbytes environment. The probe is advisory; hardware tests are required.
"""
import argparse
import subprocess
from importlib.metadata import version
import uuid
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import time

GIB = 1024 ** 3
ROOT = Path(__file__).resolve().parents[1]
CATALOG = ROOT / "docs" / "tool-catalog.md"


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, name = tempfile.mkstemp(dir=path.parent, prefix=".learning-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(value, handle, allow_nan=False)
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def catalog_examples(text):
    """Extract real published contracts; never invent availability or execution."""
    pattern = r"^### \x60([A-Za-z0-9_-]+)\x60\s*\n([\s\S]*?)(?=^### |^## |\Z)"
    records = []
    seen = set()
    for match in re.finditer(pattern, text, re.M):
        name, body = match.groups()
        schema_match = re.search(r"\x60\x60\x60json\s*\n([\s\S]*?)\n\x60\x60\x60", body)
        if not schema_match or name in seen:
            continue
        try:
            schema = json.loads(schema_match.group(1))
        except ValueError:
            continue
        if not isinstance(schema, dict):
            continue
        seen.add(name)
        description = body[:schema_match.start()].strip()[:1400]
        required = schema.get("required", [])
        properties = schema.get("properties", {})
        if not isinstance(required, list) or not isinstance(properties, dict):
            continue
        contract = {
            "tool": name, "required": required, "arguments": list(properties),
            "description": description,
        }
        records.append({
            "prompt": f"Describe the published PHOENIX tool contract for {name}.",
            "completion": json.dumps(contract, ensure_ascii=False) +
            "\nCheck the current registered schema, permissions and availability before executing. "
            "A published contract is not a successful tool receipt.",
        })
    return records


def compile_lessons(records):
    """Split by tool identity before expansion; no session data or runtime grants."""
    groups = {"train": [], "validation": [], "eval": []}
    facts = {}
    for row in records:
        contract, _ = json.JSONDecoder().raw_decode(row["completion"])
        tool = contract["tool"]
        required = contract["required"]
        arguments = contract["arguments"]
        if not all(isinstance(k, str) and k in arguments for k in required):
            raise ValueError("Invalid published required field: " + tool)
        canonical = json.dumps(contract, ensure_ascii=False, sort_keys=True)
        digest = hashlib.sha256(canonical.encode()).hexdigest()
        bucket = int(hashlib.sha256(tool.encode()).hexdigest(), 16) % 10
        split = "eval" if bucket == 0 else "validation" if bucket == 1 else "train"
        facts[tool] = {"split": split, "sha256": digest}
        rows = groups[split]
        rows.append(row)
        rows.append({"prompt": f"¿Cuál es el contrato publicado de {tool} en PHOENIX?",
                     "completion": canonical + "\nConfirma el esquema vigente y la autorización antes de actuar."})
        rows.append({"prompt": f"El registro menciona {tool}, pero el paso actual no la ofrece. ¿Cómo continúas?",
                     "completion": f"Consulta una vez el esquema autorizado de {tool} con tool_search. "
                     "Si no aparece, comprueba permisos y disponibilidad. Conserva el avance verificado. "
                     "Usa otra vía autorizada si satisface el objetivo. No repitas la búsqueda sin cambios ni afirmes que se ejecutó."})
        rows.append({"prompt": f"Se interrumpió {tool} tras despachar una acción. No llegó el recibo. ¿Se completó?",
                     "completion": "Estado desconocido. Comprueba el identificador de operación y el resultado real antes "
                     "de reintentar. Evita duplicar efectos y reanuda desde la última evidencia comprobada."})
        if required:
            rows.append({"prompt": f"Validate an empty argument object for {tool}.",
                         "completion": "Missing required fields: " + json.dumps(required, ensure_ascii=False)
                         + ". Resolve them from authorized evidence before dispatch. Do not invent values."})
    if not all(groups.values()):
        raise ValueError("Insufficient independent tool families for three splits")
    return groups, facts


def academy(out):
    text = CATALOG.read_text(encoding="utf-8")
    records = catalog_examples(text)
    if len(records) < 10:
        raise ValueError("Insufficient published tool contracts")
    groups, facts = compile_lessons(records)
    out.mkdir(parents=True, exist_ok=False)
    counts = {}
    for split, rows in groups.items():
        rows.sort(key=lambda row: hashlib.sha256(row["prompt"].encode()).digest())
        name = split + ".jsonl"
        with (out / name).open("x", encoding="utf-8") as handle:
            for row in rows:
                handle.write(json.dumps(row, ensure_ascii=False) + "\n")
        counts[split] = len(read_examples(out / name)[0])
    write_json(out / "manifest.json", {
        "catalogSha256": hashlib.sha256(text.encode()).hexdigest(), **counts,
        "source": "published-tool-catalog", "contracts": facts, "version": 2,
        "state": "compiled-only", "splitBy": "tool-name",
    })


def read_examples(path, expected=None):
    if path.stat().st_size > 32 * 1024 * 1024:
        raise ValueError("Dataset exceeds 32 MiB")
    result = []
    seen = set()
    import io
    with path.open("rb") as source:
        raw = source.read(32 * 1024 * 1024 + 1)
    if len(raw) > 32 * 1024 * 1024:
        raise ValueError("Dataset exceeds 32 MiB")
    if expected is not None and hashlib.sha256(raw).hexdigest() != expected:
        raise ValueError("Dataset changed since review; schedule a new reviewed job")
    with io.StringIO(raw.decode("utf-8"), newline=None) as handle:
        for line in handle:
            if not line.strip():
                continue
            row = json.loads(line)
            if not isinstance(row, dict) or set(row) != {"prompt", "completion"}:
                raise ValueError("Expected only prompt and completion fields")
            prompt, completion = row["prompt"], row["completion"]
            if not all(isinstance(x, str) and 0 < len(x.strip()) <= 16000
                       for x in (prompt, completion)):
                raise ValueError("Invalid example length")
            key = " ".join(prompt.casefold().split())
            if key in seen:
                raise ValueError("Duplicate prompt")
            seen.add(key)
            result.append((prompt, completion))
            if len(result) > 10000:
                raise ValueError("Too many examples")
    if not result:
        raise ValueError("Empty dataset")
    return result, seen


def probe(model, torch, output):
    if not model.is_dir():
        raise ValueError("Use a local Hugging Face checkpoint directory, not GGUF or a URL")
    config = json.loads((model / "config.json").read_text(encoding="utf-8"))
    weights = sum(p.stat().st_size for p in model.glob("*.safetensors"))
    if not weights:
        raise ValueError("Local safetensors required")
    free = total = 0
    if torch.cuda.is_available():
        free, total = torch.cuda.mem_get_info(0)
    # Deliberately conservative, advisory estimate for unquantized checkpoints.
    # Not a capability claim for already quantized or sparse models.
    required = int(weights * 0.35) + 3 * GIB
    resident = (not config.get("quantization_config") and
                free >= required + 2 * GIB and total > 2 * GIB)
    architecture = config.get("model_type", "unknown")
    streamed = architecture in ("qwen3_5", "qwen4_exp") and not config.get("quantization_config")
    distributed = False
    if sys.platform.startswith("linux") and architecture in ("llama", "qwen2", "qwen3", "mistral") and not config.get("quantization_config"):
        try:
            import psutil
            gpus = [torch.cuda.mem_get_info(i)[0] for i in range(torch.cuda.device_count())]
            distributed = (len(gpus) >= 2 and min(gpus) >= 20 * GIB
                           and all(torch.cuda.get_device_capability(i)[0] >= 8 for i in range(len(gpus)))
                           and psutil.virtual_memory().available >= weights * 0.8 + 8 * GIB
                           and sum(gpus) >= weights * 0.26 + 6 * GIB)
        except (ImportError, RuntimeError, OSError):
            pass
    return {
        "fsdpQLoRAAdmitted": bool(distributed),
        "architecture": architecture,
        "streamedLoRAAdmitted": bool(streamed and free >= 4 * GIB and shutil.disk_usage(output).free >= weights * 1.2 + 4 * GIB),
        "architectureSupportedForStreaming": bool(streamed),
        "checkpointGiB": round(weights / GIB, 2),
        "freeVramGiB": round(free / GIB, 2),
        "totalVramGiB": round(total / GIB, 2),
        "estimatedResidentGiB": round(required / GIB, 2),
        "freeDiskGiB": round(shutil.disk_usage(output).free / GIB, 2),
        "residentQLoRAAdmitted": resident,
        "alternatives": ["streamed LoRA for explicitly supported architectures",
                         "FSDP QLoRA with multiple compatible GPUs",
                         "ZeRO CPU/NVMe offload with validated backend",
                         "existing PHOENIX memory and skills without weight updates"],
    }


def encode_rows(tokenizer, rows, seq_len, torch):
    encoded = []
    for prompt, completion in rows:
        if tokenizer.chat_template:
            prefix = tokenizer.apply_chat_template(
                [{"role": "user", "content": prompt}], tokenize=False,
                add_generation_prompt=True)
        else:
            prefix = "Question: " + prompt + "\nAnswer: "
        ids = tokenizer.encode(prefix, add_special_tokens=False)
        answer = tokenizer.encode(completion, add_special_tokens=False)
        if tokenizer.eos_token_id is not None:
            answer.append(tokenizer.eos_token_id)
        # Refuse truncation instead of silently changing a tool contract.
        if not ids or not answer or len(ids) + len(answer) > seq_len:
            raise ValueError("Example exceeds sequence budget; shorten reviewed examples or adjust --seq-len")
        encoded.append((
            torch.tensor([ids + answer], dtype=torch.long),
            torch.tensor([[-100] * len(ids) + answer], dtype=torch.long),
        ))
    return encoded


def heldout_loss(model, rows, torch):
    model.eval()
    losses = []
    with torch.no_grad():
        for ids, labels in rows:
            value = model(input_ids=ids.to("cuda:0"), labels=labels.to("cuda:0")).loss
            losses.append(float(value.detach().cpu()))
    average = sum(losses) / len(losses)
    if not math.isfinite(average):
        raise ValueError("Non-finite validation loss")
    return average


def contract_fields(text):
    """Score only structured catalog contracts, not free-form user answers."""
    start = text.find("{")
    if start < 0:
        return None
    try:
        value, _ = json.JSONDecoder().raw_decode(text[start:])
    except ValueError:
        return None
    if not isinstance(value, dict) or not isinstance(value.get("tool"), str):
        return None
    fields = []
    for key in ("required", "arguments"):
        items = value.get(key)
        if not isinstance(items, list) or not all(isinstance(x, str) for x in items):
            return None
        fields.append(tuple(sorted(set(items))))
    return (value["tool"], *fields)


def contract_cases(rows, limit):
    candidates = [(prompt, completion) for prompt, completion in rows
                  if contract_fields(completion) is not None]
    return sorted(candidates, key=lambda row: hashlib.sha256(row[0].encode()).digest())[:limit]


def contract_results(model, tokenizer, rows, seq_len, torch):
    """Greedy held-out generated answers; compare the exact structured contract."""
    correct = []
    model.eval()
    with torch.no_grad():
        for prompt, completion in rows:
            prefix = tokenizer.apply_chat_template(
                [{"role": "user", "content": prompt}], tokenize=False,
                add_generation_prompt=True) if tokenizer.chat_template else "Question: " + prompt + "\nAnswer: "
            ids = tokenizer.encode(prefix, add_special_tokens=False)
            answer_budget = min(384, seq_len - len(ids))
            if answer_budget < 1:
                raise ValueError("Contract evaluation exceeds context budget")
            inputs = torch.tensor([ids], dtype=torch.long, device="cuda:0")
            result = model.generate(input_ids=inputs, attention_mask=torch.ones_like(inputs),
                                    max_new_tokens=answer_budget, do_sample=False,
                                    use_cache=False, pad_token_id=tokenizer.eos_token_id)
            actual = tokenizer.decode(result[0, len(ids):], skip_special_tokens=True)
            correct.append(contract_fields(actual) == contract_fields(completion))
    return correct


def compare_contracts(cases, before, after):
    """A gain on one tool must never cancel a regression on another."""
    if not cases or len(cases) != len(before) or len(before) != len(after):
        raise ValueError("Incomplete paired contract evaluation")
    lost = []
    gained = []
    for (prompt, _), old, new in zip(cases, before, after):
        if type(old) is not bool or type(new) is not bool:
            raise ValueError("Missing contract verdict")
        if old != new:
            (lost if old else gained).append(hashlib.sha256(prompt.encode()).hexdigest())
    return {"candidateContractPass": sum(after), "contractRegressions": lost,
            "contractGains": gained, "contractRetentionPassed": not lost}


def file_digest(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(4 * 1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def checkpoint_digest(model):
    # Check actual weights, not just an architecture string or directory name.
    weights = sorted(model.glob("*.safetensors"))
    if not weights:
        raise ValueError("No local safetensors checkpoint")
    files = [model / "config.json", *weights]
    files.extend(path for path in (model / "tokenizer.json", model / "tokenizer.model",
                                   model / "tokenizer_config.json") if path.is_file())
    return hashlib.sha256(json.dumps([(path.name, file_digest(path)) for path in files]).encode()).hexdigest()


def checked_parent(adapter, base_id, train_ids, eval_ids):
    meta = json.loads((adapter / "phoenix-lineage.json").read_text(encoding="utf-8"))
    if (meta.get("base") != base_id or
            meta.get("weights") != file_digest(adapter / "adapter_model.safetensors") or
            meta.get("config") != file_digest(adapter / "adapter_config.json")):
        raise ValueError("Adapter or base checkpoint identity changed")
    if meta.get("contractRetentionPassed") is False:
        raise ValueError("Adapter lost previously verified contracts")
    previous_train = set(meta["training"])
    previous_eval = set(meta["evaluation"])
    if previous_eval & train_ids or previous_train & eval_ids:
        raise ValueError("Previous training and held-out prompts must stay separate")
    return previous_train | train_ids, previous_eval | eval_ids


def run_qlora(args, torch, report):
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
    from peft import LoraConfig, PeftModel, get_peft_model, prepare_model_for_kbit_training

    train, train_keys = read_examples(args.train, getattr(args, "train_sha256", None))
    heldout, eval_keys = read_examples(args.eval, getattr(args, "eval_sha256", None))
    if train_keys & eval_keys:
        raise ValueError("Train/evaluation prompts overlap")
    if len(heldout) < 2:
        raise ValueError("At least two held-out examples are required")
    free, total = torch.cuda.mem_get_info(0)
    budget = min(int(total * 0.85), free - 2 * GIB)
    if budget <= 0:
        raise ValueError("GPU reserve unavailable")
    torch.cuda.set_per_process_memory_fraction(budget / total, 0)
    torch.manual_seed(42)
    dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
    tokenizer = AutoTokenizer.from_pretrained(
        str(args.model), local_files_only=True, trust_remote_code=False)
    training = encode_rows(tokenizer, train, args.seq_len, torch)
    testing = encode_rows(tokenizer, heldout, args.seq_len, torch)
    quant = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4",
                               bnb_4bit_use_double_quant=True,
                               bnb_4bit_compute_dtype=dtype)
    model = AutoModelForCausalLM.from_pretrained(
        str(args.model), quantization_config=quant, device_map={"": 0},
        local_files_only=True, trust_remote_code=False, use_safetensors=True)
    model.config.use_cache = False
    model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
    base_id = checkpoint_digest(args.model)
    train_ids, eval_ids = ({hashlib.sha256(k.encode()).hexdigest() for k in keys}
                           for keys in (train_keys, eval_keys))
    if args.resume_adapter:
        parent = args.resume_adapter.resolve(strict=True)
        train_ids, eval_ids = checked_parent(parent, base_id, train_ids, eval_ids)
        model = PeftModel.from_pretrained(model, str(parent), is_trainable=True,
                                         local_files_only=True, use_safetensors=True)
    baseline = heldout_loss(model, testing, torch)
    cases = contract_cases(heldout, args.contract_eval_cases)
    before = contract_results(model, tokenizer, cases, args.seq_len, torch) if cases else None
    if not args.resume_adapter:
        model = get_peft_model(model, LoraConfig(
            r=args.rank, lora_alpha=2 * args.rank, lora_dropout=0.05,
            target_modules="all-linear", bias="none", task_type="CAUSAL_LM"))
    model.train()
    trainable = [parameter for parameter in model.parameters() if parameter.requires_grad]
    trainable_count = sum(p.numel() for p in trainable)
    processed_tokens = 0
    processed_examples = 0
    started = time.monotonic()
    optimizer = torch.optim.AdamW(trainable, lr=1e-4)
    model.train()
    evidence = {"contractCases": len(cases), "baselineContractPass": sum(before)} if cases else {}
    report("running", 0, args.steps, baselineLoss=baseline, evalExamples=len(testing),
           trainableParameters=trainable_count, **evidence)
    for step in range(args.steps):
        optimizer.zero_grad(set_to_none=True)
        total_loss = 0.0
        for offset in range(args.accumulation):
            ids, labels = training[(step * args.accumulation + offset) % len(training)]
            loss = model(input_ids=ids.to("cuda:0"), labels=labels.to("cuda:0")).loss
            value = float(loss.detach().cpu())
            if not math.isfinite(value):
                raise ValueError("Non-finite training loss")
            (loss / args.accumulation).backward()
            processed_tokens += int((labels[:, 1:] != -100).sum().item())
            processed_examples += 1
            total_loss += value / args.accumulation
        torch.nn.utils.clip_grad_norm_(trainable, 1.0, error_if_nonfinite=True)
        optimizer.step()
        report("running", step + 1, args.steps, loss=total_loss, baselineLoss=baseline,
               trainableParameters=trainable_count, trainedTokens=processed_tokens,
               trainedExamples=processed_examples, evalExamples=len(testing),
               trainingSeconds=time.monotonic() - started,
               peakVramMiB=torch.cuda.max_memory_allocated(0) / (1024 ** 2))
    final = heldout_loss(model, testing, torch)
    if cases:
        after = contract_results(model, tokenizer, cases, args.seq_len, torch)
        evidence.update(compare_contracts(cases, before, after))
    destination = args.output / "candidate"
    model.save_pretrained(str(destination), safe_serialization=True)
    write_json(destination / "phoenix-lineage.json", {
        "base": base_id, "weights": file_digest(destination / "adapter_model.safetensors"),
        "config": file_digest(destination / "adapter_config.json"),
        "training": sorted(train_ids), "evaluation": sorted(eval_ids),
        "resumed": bool(args.resume_adapter),
        "contractRetentionPassed": evidence.get("contractRetentionPassed"),
    })
    write_json(args.output / "evaluation.json", {
        "baselineLoss": baseline, "evalLoss": final, "evalExamples": len(testing),
        "candidateOnly": True, "activationApproved": False,
        "lossImproved": final < baseline, **evidence,
    })
    report("completed", args.steps, args.steps, baselineLoss=baseline,
           evalLoss=final, peakVramMiB=torch.cuda.max_memory_allocated(0) / (1024 ** 2), **evidence)


def streamed_loss(trainer, rows, torch):
    # AirLLM 4.0.1 exposes training but no public loss-only method. Use the
    # version-matched streaming forward path, never train_step on holdout.
    from airllm.chunked_ce import chunked_linear_cross_entropy
    values = []
    with torch.no_grad():
        for ids, labels in rows:
            ids = ids.to(trainer.device)
            labels = labels.to(trainer.device)
            mask = torch.ones_like(ids)
            hidden, extras = trainer._embed_and_context(ids, mask)
            for layer in range(trainer._n_decoder_layers()):
                hidden = trainer._run_streamed(("decoder", layer), hidden, extras, grad=False)
            hidden = trainer._run_streamed(("norm",), hidden, extras, grad=False)
            value = float(chunked_linear_cross_entropy(
                hidden[:, :-1, :], trainer.layers[-1].weight, labels[:, 1:],
                chunk_size=trainer.ce_chunk_size).detach().cpu())
            if not math.isfinite(value):
                raise ValueError("Non-finite streamed validation loss")
            values.append(value)
    return sum(values) / len(values)


def run_streamed(args, torch, report, architecture):
    # Explicitly restricted to the API and architectures inspected upstream.
    if version("airllm") != "4.0.1":
        raise ValueError("Install the reviewed AirLLM 4.0.1 backend")
    from airllm.airllm_lora import AirLLMLoRA, AirLLMLoRAQwen4Exp
    train, train_keys = read_examples(args.train, getattr(args, "train_sha256", None))
    heldout, eval_keys = read_examples(args.eval, getattr(args, "eval_sha256", None))
    if train_keys & eval_keys or len(heldout) < 2:
        raise ValueError("Separate evaluation dataset required")
    from transformers import AutoTokenizer
    tokenizer = AutoTokenizer.from_pretrained(
        str(args.model), local_files_only=True, trust_remote_code=False)
    training = encode_rows(tokenizer, train, args.seq_len, torch)
    testing = encode_rows(tokenizer, heldout, args.seq_len, torch)
    free, total = torch.cuda.mem_get_info(0)
    budget = min(int(total * 0.85), free - 2 * GIB)
    if budget <= 0:
        raise ValueError("GPU reserve unavailable")
    torch.cuda.set_per_process_memory_fraction(budget / total, 0)
    torch.manual_seed(42)
    cls = AirLLMLoRAQwen4Exp if architecture == "qwen4_exp" else AirLLMLoRA
    trainer = cls(str(args.model), device="cuda:0", max_seq_len=args.seq_len,
                  lora_r=args.rank, lora_alpha=2 * args.rank,
                  delete_original=False, prefetching=False,
                  layer_shards_saving_path=str(args.output / "shards"))
    baseline = streamed_loss(trainer, testing, torch)
    started = time.monotonic()
    processed = 0
    report("running", 0, args.steps, baselineLoss=baseline, evalExamples=len(testing))
    for index in range(args.steps):
        ids, labels = training[index % len(training)]
        value = trainer.train_step(ids, labels=labels, attention_mask=torch.ones_like(ids))
        if not math.isfinite(value):
            raise ValueError("Non-finite streamed training loss")
        processed += int((labels[:, 1:] != -100).sum().item())
        report("running", index + 1, args.steps, loss=value, baselineLoss=baseline,
               trainedTokens=processed, trainedExamples=index + 1,
               trainingSeconds=time.monotonic() - started,
               peakVramMiB=torch.cuda.max_memory_allocated(0) / (1024 ** 2))
    final = streamed_loss(trainer, testing, torch)
    trainer.save_adapter(str(args.output / "candidate.pt"))
    write_json(args.output / "evaluation.json", {
        "baselineLoss": baseline, "evalLoss": final, "evalExamples": len(testing),
        "candidateOnly": True, "activationApproved": False, "lossImproved": final < baseline,
    })
    report("completed", args.steps, args.steps, baselineLoss=baseline, evalLoss=final,
           peakVramMiB=torch.cuda.max_memory_allocated(0) / (1024 ** 2))


def update_history(path, sample):
    """Persist a bounded series of actual worker receipts; never raw examples."""
    prior = []
    try:
        if path.stat().st_size <= 1024 * 1024:
            prior = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass
    if not isinstance(prior, list):
        prior = []
    prior = [row for row in prior if isinstance(row, dict) and row.get("runId") != sample["runId"]]
    write_json(path, [sample] + prior[:31])


def learning_home():
    return Path(os.environ.get("DSH_HOME", "").strip() or Path.home() / ".dsh").expanduser().resolve() / "local-learning"


def schedule_idle(args):
    root = learning_home()
    schedule = root / "schedule.json"
    if not args.enabled:
        write_json(schedule, {"enabled": False})
        return
    if not args.reviewed_data or not all(
            path is not None for path in (args.model, args.train, args.eval)):
        raise ValueError("Explicit reviewed data and local paths required")
    if not (300 <= args.idle_seconds <= 86400 and 1 <= args.steps <= 100):
        raise ValueError("Idle training schedule is outside resource bounds")
    start, end = getattr(args, "start_hour", None), getattr(args, "end_hour", None)
    if (start is None) != (end is None) or (start is not None and not (0 <= start < 24 and 0 <= end < 24 and start != end)):
        raise ValueError("Provide two distinct local hours in 0..23")
    args.train_sha256, args.eval_sha256 = file_digest(args.train), file_digest(args.eval)
    train, train_keys = read_examples(args.train, getattr(args, "train_sha256", None))
    heldout, eval_keys = read_examples(args.eval, getattr(args, "eval_sha256", None))
    if train_keys & eval_keys or len(heldout) < 2 or not train:
        raise ValueError("Separate evaluation dataset required")
    model = args.model.resolve()
    if not (model / "config.json").is_file() or not list(model.glob("*.safetensors")):
        raise ValueError("Local Hugging Face checkpoint required")
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,100}", args.model_label):
        raise ValueError("Public model label required")
    job = {"id": uuid.uuid4().hex, "enabled": True, "reviewedData": True,
           "model": str(model), "train": str(args.train.resolve()),
           "eval": str(args.eval.resolve()), "modelLabel": args.model_label,
           "backend": args.backend, "steps": args.steps, "idleSeconds": args.idle_seconds}
    job.update(trainSha256=args.train_sha256, evalSha256=args.eval_sha256)
    if start is not None:
        job.update(startHour=start, endHour=end)
    if getattr(args, "resume_adapter", None):
        if args.backend != "qlora":
            raise ValueError("Resume requires QLoRA")
        job["resumeAdapter"] = str(args.resume_adapter.resolve(strict=True))
    write_json(schedule, job)
    print(json.dumps({"scheduled": True, "id": job["id"], "idleSeconds": args.idle_seconds}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    academy_parser = commands.add_parser("academy")
    academy_parser.add_argument("output", type=Path)
    idle_parser = commands.add_parser("schedule")
    idle_parser.add_argument("--enabled", action=argparse.BooleanOptionalAction, default=True)
    idle_parser.add_argument("--model", type=Path)
    idle_parser.add_argument("--resume-adapter", type=Path)
    idle_parser.add_argument("--train", type=Path)
    idle_parser.add_argument("--eval", type=Path)
    idle_parser.add_argument("--reviewed-data", action="store_true")
    idle_parser.add_argument("--model-label", default="local-model")
    idle_parser.add_argument("--backend", choices=("qlora", "airllm"), default="qlora")
    idle_parser.add_argument("--steps", type=int, default=20)
    idle_parser.add_argument("--start-hour", type=int, help="Earliest local start hour, inclusive")
    idle_parser.add_argument("--end-hour", type=int, help="End of local admission window, exclusive")
    idle_parser.add_argument("--idle-seconds", type=int, default=600)
    for command in ("probe", "train"):
        child = commands.add_parser(command)
        child.add_argument("--model", type=Path, required=True)
        child.add_argument("--output", type=Path, required=True)
        if command == "train":
            child.add_argument("--resume-adapter", type=Path)
            child.add_argument("--train-sha256")
            child.add_argument("--eval-sha256")
            child.add_argument("--train", type=Path, required=True)
            child.add_argument("--eval", type=Path, required=True)
            child.add_argument("--reviewed-data", action="store_true", required=True)
            child.add_argument("--report-telemetry", action="store_true")
            child.add_argument("--backend", choices=("auto", "qlora", "airllm", "fsdp"), default="auto")
            child.add_argument("--model-label", default=None, help="Optional public model label, never an absolute path")
            child.add_argument("--steps", type=int, default=20)
            child.add_argument("--seq-len", type=int, default=512)
            child.add_argument("--rank", type=int, default=8)
            child.add_argument("--contract-eval-cases", type=int, default=8)
            child.add_argument("--accumulation", type=int, default=None)
    args = parser.parse_args()
    if args.command == "academy":
        academy(args.output)
        return
    if args.command == "schedule":
        schedule_idle(args)
        return
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    import torch
    args.model = args.model.resolve()
    args.output = args.output.resolve()
    if args.output == args.model or args.model in args.output.parents:
        raise ValueError("Output must be separate from the base checkpoint")
    parent = args.output.parent
    if not parent.is_dir():
        raise ValueError("Output parent must already exist")
    plan = probe(args.model, torch, parent)
    print(json.dumps(plan, indent=2))
    if args.command == "probe":
        return
    backend = args.backend
    if backend == "auto":
        backend = "qlora" if plan["residentQLoRAAdmitted"] else (
            "airllm" if plan["streamedLoRAAdmitted"] else "fsdp")
    admitted = {"qlora": plan["residentQLoRAAdmitted"], "airllm": plan["streamedLoRAAdmitted"],
                "fsdp": plan["fsdpQLoRAAdmitted"]}
    if plan["freeDiskGiB"] < 4 or not admitted[backend]:
        raise ValueError("No admitted training backend. Use memory learning or a validated distributed backend.")
    if args.resume_adapter and backend != "qlora":
        raise ValueError("Resume requires QLoRA")
    if args.accumulation is None:
        args.accumulation = 1 if backend == "airllm" else 4
    if backend == "airllm" and args.accumulation != 1:
        raise ValueError("Streamed LoRA uses one example per optimizer step; set --accumulation 1")
    if not (1 <= args.steps <= 1000 and 128 <= args.seq_len <= 2048
            and 1 <= args.rank <= 32 and 1 <= args.accumulation <= 16
            and 0 <= args.contract_eval_cases <= 32):
        raise ValueError("Training limits exceeded")
    home = Path(os.environ.get("DSH_HOME", "").strip() or Path.home() / ".dsh").expanduser().resolve()
    telemetry = home / "telemetry" / "local-training.json"
    lock = home / "telemetry" / "local-training.lock"
    lock.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    # Never launch competing workers. Stale locks require explicit owner inspection.
    fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, "w") as handle:
        handle.write(str(os.getpid()))
    # Local label and configuration fingerprint, not a hash of every base weight.
    config_digest = hashlib.sha256((args.model / "config.json").read_bytes()).hexdigest()
    label = args.model_label or plan["architecture"]
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,100}", label):
        label = "local-model"
    last = {"step": 0, "totalSteps": args.steps, "runId": uuid.uuid4().hex,
            "model": label, "configId": config_digest, "backend": backend, "curve": []}
    start = time.monotonic()

    def report(state, step, total, **metrics):
        last.update(metrics, step=step, totalSteps=total, state=state,
                    elapsedSeconds=time.monotonic() - start, at=int(time.time() * 1000))
        if state == "running" and "loss" in metrics:
            points = last["curve"]
            points.append({"step": step, "loss": metrics["loss"]})
            last["curve"] = points[-60:]
        write_json(args.output / "status.json", last)
        if args.report_telemetry:
            write_json(telemetry, last)
            update_history(telemetry.with_name("local-training-history.json"), last)

    try:
        args.output.mkdir(exist_ok=False, mode=0o700)
        report("running", 0, args.steps)
        try:
            if backend == "airllm":
                run_streamed(args, torch, report, plan["architecture"])
            elif backend == "fsdp":
                config = args.output / "fsdp-config.json"
                write_json(config, {
                    "compute_environment": "LOCAL_MACHINE", "distributed_type": "FSDP",
                    "debug": False, "num_machines": 1, "num_processes": torch.cuda.device_count(),
                    "machine_rank": 0, "main_training_function": "main",
                    "mixed_precision": "no", "rdzv_backend": "static", "same_network": True,
                    "use_cpu": False, "fsdp_config": {
                        "fsdp_version": 1, "fsdp_auto_wrap_policy": "TRANSFORMER_BASED_WRAP",
                        "fsdp_backward_prefetch": "BACKWARD_PRE", "fsdp_cpu_ram_efficient_loading": True,
                        "fsdp_forward_prefetch": False, "fsdp_offload_params": True,
                        "fsdp_sharding_strategy": "FULL_SHARD", "fsdp_state_dict_type": "SHARDED_STATE_DICT",
                        "fsdp_sync_module_states": True, "fsdp_use_orig_params": False,
                    },
                })
                command = [sys.executable, "-m", "accelerate.commands.launch", "--config_file", str(config),
                           str(Path(__file__).with_name("phoenix-local-fsdp.py")),
                           "--model", str(args.model), "--output", str(args.output),
                           "--train", str(args.train.resolve()), "--eval", str(args.eval.resolve()),
                           "--steps", str(args.steps), "--seq-len", str(args.seq_len),
                           "--rank", str(args.rank), "--accumulation", str(args.accumulation)]
                if args.report_telemetry:
                    command += ["--telemetry", str(telemetry)]
                subprocess.run(command, check=True)
                receipt = json.loads((args.output / "status.json").read_text(encoding="utf-8"))
                if receipt.get("runId") != last["runId"] or receipt.get("state") != "completed":
                    raise ValueError("Distributed training produced no completed receipt")
                last.update(receipt)
                report("completed", args.steps, args.steps)
            else:
                run_qlora(args, torch, report)
        except BaseException:
            if backend == "fsdp":
                try:
                    receipt = json.loads((args.output / "status.json").read_text(encoding="utf-8"))
                    if receipt.get("runId") == last["runId"]:
                        last.update(receipt)
                except (OSError, ValueError):
                    pass
            report("failed", last["step"], args.steps)
            raise
    finally:
        lock.unlink()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"Local learning stopped: {type(exc).__name__}", file=sys.stderr)
        sys.exit(1)
