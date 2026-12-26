"""Single spoken track lock for the isolated PHOENIX H3 test."""
import torch
import torch.nn.functional as F
import comfy.audio
from comfy.nested_tensor import NestedTensor
from comfy_extras.nodes_minimax_h3 import _encode_ref_audio

class PhoenixH3LockedDialogue:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"latent": ("LATENT",), "audio_vae": ("VAE",),
                "audio": ("AUDIO",), "frames": ("INT", {"default": 124, "min": 1, "max": 1240})}}
    RETURN_TYPES = ("LATENT", "AUDIO")
    RETURN_NAMES = ("locked_av", "exact_dialogue")
    FUNCTION = "apply"
    CATEGORY = "PHOENIX/test"
    def apply(self, latent, audio_vae, audio, frames):
        samples = latent["samples"]
        if not getattr(samples, "is_nested", False) or len(samples.tensors) != 2:
            raise ValueError("Expected a joint H3 latent")
        video, template = samples.tensors
        if video.shape[0] != 1 or template.ndim != 4 or template.shape[:3] != (1, 32, 2):
            raise ValueError("Unsupported H3 audio latent shape")
        rate = int(getattr(audio_vae, "audio_sample_rate", 32000))
        wav = audio["waveform"]
        if wav.ndim != 3 or wav.shape[0] != 1 or wav.shape[1] not in (1, 2) or not torch.isfinite(wav).all():
            raise ValueError("Invalid dialogue WAV")
        if audio["sample_rate"] != rate:
            wav = comfy.audio.resample(wav, audio["sample_rate"], rate)
        if wav.shape[1] == 1:
            wav = wav.repeat(1, 2, 1)
        n = round(rate * frames / 24)
        lead = 0
        if wav.shape[-1] != n:
            raise ValueError("Protected audio timeline must exactly match shot clock")
        wav = F.pad(wav, (lead, n-lead-wav.shape[-1]))
        exact = {"waveform": wav, "sample_rate": rate}
        coded, _ = _encode_ref_audio(audio_vae, exact)
        if coded.shape[:-1] != template.shape[:-1] or abs(coded.shape[-1]-template.shape[-1]) > 3:
            raise ValueError(f"Unexpected encoded H3 audio length {coded.shape} vs {template.shape}")
        if coded.shape[-1] < template.shape[-1]:
            coded = F.pad(coded, (0, template.shape[-1] - coded.shape[-1]))
        coded = coded[..., :template.shape[-1]].to(template)
        masks = latent.get("noise_mask")
        video_mask = masks.tensors[0] if getattr(masks, "is_nested", False) else torch.ones_like(video)
        result = dict(latent, samples=NestedTensor((video,coded)),
                      noise_mask=NestedTensor((video_mask,torch.zeros_like(template))))
        print(f"[PHOENIX] locked dialogue: {n/rate:.3f}s, {template.shape[-1]} audio tokens, video mask preserved", flush=True)
        return (result,exact)

NODE_CLASS_MAPPINGS = {"PhoenixH3LockedDialogue": PhoenixH3LockedDialogue}
