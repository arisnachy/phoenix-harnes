"""PHOENIX H3 masked latent adapter — qualification-only, no I/O or network."""
import torch
import comfy.model_management
import comfy.nested_tensor
from comfy_api.latest import ComfyExtension, io
from .mask_core import temporal_shape, pooled_matte

class PhoenixH3LocalizedInpaintLatent(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id="PhoenixH3LocalizedInpaintLatent",display_name="PHOENIX H3 Localized Inpaint (qualification only)",category="model/latent/minimax",
            inputs=[io.Vae.Input("vae"),io.Vae.Input("audio_vae"),io.Image.Input("plate"),io.Image.Input("mask_frames"),io.Audio.Input("source_audio")],
            outputs=[io.Latent.Output()])
    @classmethod
    def execute(cls,vae,audio_vae,plate,mask_frames,source_audio):
        if plate.ndim!=4 or plate.shape[-1]!=3 or mask_frames.shape[:3]!=plate.shape[:3]: raise ValueError("exact source/mask frame geometry required")
        n,h,w,_=plate.shape; t,at=temporal_shape(n)
        if h%32 or w%32 or w>864 or h>480: raise ValueError("qualify bounded 480p geometry")
        if not torch.isfinite(plate).all() or torch.amin(plate)<0 or torch.amax(plate)>1.0001: raise ValueError("bad source plate range")
        # Validate and build mask before expensive VAE. The final tight matte is
        # independent; this latent region is conservative enough not to miss transient pixels.
        m=pooled_matte(mask_frames,(1,24,t,h//16,w//16))
        waveform=source_audio.get("waveform"); sr=source_audio.get("sample_rate")
        if sr!=32000 or int(getattr(audio_vae,"audio_sample_rate",32000))!=sr: raise ValueError("expected exact 32k source audio")
        if not isinstance(waveform,torch.Tensor) or waveform.ndim!=3 or waveform.shape[:2]!=(1,2): raise ValueError("stereo source audio needed")
        required=round(n*32000/24)
        if waveform.shape[-1]!=required or not torch.isfinite(waveform).all(): raise ValueError("audio plate timing must be exact, host pads context before node")
        video=vae.encode(plate)
        if tuple(video.shape)!=(1,24,t,h//16,w//16): raise ValueError("unexpected video VAE shape")
        audio=audio_vae.encode(waveform.movedim(1,-1))
        if tuple(audio.shape)!=(1,32,2,at): raise ValueError("unexpected audio VAE shape, do not guess")
        dev=comfy.model_management.intermediate_device()
        video=video.to(dev); audio=audio.to(dev)
        # A separate explicit zero mask prevents sampler defaulting absent audio
        # modality to all ones. Regardless, NEVER deliver decoded VAE audio.
        amask=torch.zeros_like(audio)
        vmask=m.to(dev)
        return io.NodeOutput({"samples":comfy.nested_tensor.NestedTensor((video,audio)),
            "noise_mask":comfy.nested_tensor.NestedTensor((vmask,amask))})
class PhoenixH3LocalizedExtension(ComfyExtension):
    async def get_node_list(self): return [PhoenixH3LocalizedInpaintLatent]
async def comfy_entrypoint(): return PhoenixH3LocalizedExtension()
