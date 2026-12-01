#!/usr/bin/env python3
"""FSDP1 QLoRA worker for compatible Linux multi-GPU systems.

Invoked by phoenix-local-learning.py through Accelerate, not by the chat.
Only local checkpoints and reviewed datasets are accepted. Reports actual
Trainer metrics on rank zero; never pushes weights or activates adapters.
"""
import argparse
import importlib.util
import json
import math
import os
from pathlib import Path
import time

spec = importlib.util.spec_from_file_location(
    "phoenix_learning", Path(__file__).with_name("phoenix-local-learning.py"))
learning = importlib.util.module_from_spec(spec)
spec.loader.exec_module(learning)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("model", "output", "train", "eval"):
        parser.add_argument("--" + key, type=Path, required=True)
    for key in ("steps", "seq-len", "rank", "accumulation"):
        parser.add_argument("--" + key, type=int, required=True)
    parser.add_argument("--telemetry", type=Path)
    args = parser.parse_args()
    if int(os.environ.get("WORLD_SIZE", "1")) < 2 or os.environ.get("ACCELERATE_USE_FSDP", "").lower() != "true":
        raise ValueError("Launch only through the PHOENIX Accelerate FSDP controller")
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    import torch
    from peft import LoraConfig, get_peft_model
    from transformers import (AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig,
                              Trainer, TrainerCallback, TrainingArguments)

    if not torch.cuda.is_available():
        raise ValueError("CUDA is required")
    status_path = args.output / "status.json"
    status = json.loads(status_path.read_text(encoding="utf-8"))
    if status.get("state") != "running" or status.get("backend") != "fsdp":
        raise ValueError("No authorized FSDP run")
    train, train_keys = learning.read_examples(args.train)
    heldout, eval_keys = learning.read_examples(args.eval)
    if train_keys & eval_keys or len(heldout) < 2:
        raise ValueError("Separate evaluation dataset required")
    tokenizer = AutoTokenizer.from_pretrained(
        str(args.model), local_files_only=True, trust_remote_code=False)
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token = tokenizer.eos_token
    if tokenizer.pad_token_id is None:
        raise ValueError("Tokenizer has no usable padding token")
    training = learning.encode_rows(tokenizer, train, args.seq_len, torch)
    testing = learning.encode_rows(tokenizer, heldout, args.seq_len, torch)

    class Rows(torch.utils.data.Dataset):
        def __init__(self, rows):
            self.rows = rows

        def __len__(self):
            return len(self.rows)

        def __getitem__(self, index):
            ids, labels = self.rows[index]
            return {"input_ids": ids[0], "labels": labels[0]}

    def collate(rows):
        ids = torch.nn.utils.rnn.pad_sequence(
            [row["input_ids"] for row in rows], batch_first=True,
            padding_value=tokenizer.pad_token_id)
        labels = torch.nn.utils.rnn.pad_sequence(
            [row["labels"] for row in rows], batch_first=True, padding_value=-100)
        mask = torch.nn.utils.rnn.pad_sequence(
            [torch.ones_like(row["input_ids"]) for row in rows],
            batch_first=True, padding_value=0)
        return {"input_ids": ids, "labels": labels, "attention_mask": mask}

    # Create arguments before model loading to activate Accelerate's FSDP env.
    training_args = TrainingArguments(
        output_dir=str(args.output / "candidate"), max_steps=args.steps,
        per_device_train_batch_size=1, per_device_eval_batch_size=1,
        gradient_accumulation_steps=args.accumulation,
        gradient_checkpointing=True, gradient_checkpointing_kwargs={"use_reentrant": True},
        bf16=True, learning_rate=1e-4, max_grad_norm=1.0, seed=42,
        logging_steps=1, eval_strategy="steps", eval_steps=args.steps,
        eval_on_start=True, save_strategy="no", report_to=[],
        remove_unused_columns=False, disable_tqdm=True, push_to_hub=False,
        dataloader_num_workers=0, logging_first_step=True)
    quant = BitsAndBytesConfig(
        load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_use_double_quant=True,
        bnb_4bit_compute_dtype=torch.bfloat16, bnb_4bit_quant_storage=torch.bfloat16)
    model = AutoModelForCausalLM.from_pretrained(
        str(args.model), quantization_config=quant, dtype=torch.bfloat16,
        local_files_only=True, trust_remote_code=False, use_safetensors=True)
    model.config.use_cache = False
    model = get_peft_model(model, LoraConfig(
        r=args.rank, lora_alpha=2 * args.rank, lora_dropout=0.05,
        target_modules="all-linear", bias="none", task_type="CAUSAL_LM"))
    model.enable_input_require_grads()
    started = time.monotonic()
    status["evalExamples"] = len(testing)

    def publish(step, **metrics):
        status.update(metrics, step=step, at=int(time.time() * 1000),
                      trainingSeconds=time.monotonic() - started)
        learning.write_json(status_path, status)
        if args.telemetry:
            learning.write_json(args.telemetry, status)
            learning.update_history(args.telemetry.with_name("local-training-history.json"), status)

    class Evidence(TrainerCallback):
        def on_log(self, args, state, control, logs=None, **kwargs):
            if not state.is_world_process_zero or not logs or "loss" not in logs:
                return
            loss = float(logs["loss"])
            if not math.isfinite(loss):
                raise ValueError("Non-finite training loss")
            status["curve"] = (status.get("curve", []) + [
                {"step": state.global_step, "loss": loss}])[-60:]
            publish(state.global_step, loss=loss)

        def on_evaluate(self, args, state, control, metrics=None, **kwargs):
            if not state.is_world_process_zero or not metrics or "eval_loss" not in metrics:
                return
            value = float(metrics["eval_loss"])
            if not math.isfinite(value):
                raise ValueError("Non-finite evaluation loss")
            if state.global_step == 0:
                publish(0, baselineLoss=value)
            elif state.global_step == status["totalSteps"]:
                publish(state.global_step, evalLoss=value)

    trainer = Trainer(
        model=model, args=training_args, train_dataset=Rows(training),
        eval_dataset=Rows(testing), data_collator=collate,
        processing_class=tokenizer, callbacks=[Evidence()])
    if not trainer.is_fsdp_enabled:
        raise ValueError("FSDP was not enabled by Accelerate")
    trainer.train()
    trainer.accelerator.state.fsdp_plugin.set_state_dict_type("FULL_STATE_DICT")
    trainer.save_model(str(args.output / "candidate"))
    if trainer.is_world_process_zero():
        if "baselineLoss" not in status or "evalLoss" not in status:
            raise ValueError("Missing paired held-out evaluation")
        if not (args.output / "candidate" / "adapter_model.safetensors").is_file():
            raise ValueError("No independently saved adapter")
        learning.write_json(args.output / "evaluation.json", {
            "baselineLoss": status["baselineLoss"], "evalLoss": status["evalLoss"],
            "evalExamples": len(testing), "candidateOnly": True, "activationApproved": False,
            "lossImproved": status["evalLoss"] < status["baselineLoss"],
        })
        status["state"] = "completed"
        publish(args.steps)


if __name__ == "__main__":
    main()
