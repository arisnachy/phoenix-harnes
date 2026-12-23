"""Standalone Comfy plugin. Opt in only for an exclusive qualified PHOENIX job."""
import logging, os
from pathlib import Path
import torch
import folder_paths
from comfy_api.latest import ComfyExtension, io
from .preview_core import insert_preview, publish_candidate

class TakePreview(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNGTakePreview',display_name='PHOENIX Local Candidate Preview',category='PHOENIX',
                         inputs=[io.Custom('NG_CHUNK').Input('chunk'),io.Latent.Input('sampled'),io.Vae.Input('vae'),io.Vae.Input('audio_vae')],
                         outputs=[io.Latent.Output()])

    @classmethod
    def execute(cls,chunk,sampled,vae,audio_vae):
        # Same owned execution thread, no second model process or concurrent GPU request.
        job=chunk[0] if isinstance(chunk,list) else chunk
        c=job.chunk
        try:
            owned=Path(os.environ['PHOENIX_NG_PREVIEW_OUTPUT']).resolve(strict=True)
            if owned!=Path(folder_paths.get_output_directory()).resolve(strict=True):
                raise ValueError('Preview requested outside owned job')
            if not sampled['samples'].is_nested: raise ValueError('Expected combined AV latent')
            v,a=sampled['samples'].unbind()
            if v.ndim!=5 or v.shape[:2]!=(1,24) or a.ndim!=4 or a.shape[:3]!=(1,32,2): raise ValueError('Unexpected H3 AV latent')
            with torch.inference_mode():
                frames=vae.decode(v)
                if frames.ndim==5: frames=frames.reshape(-1,*frames.shape[-3:])
                if len(frames)!=c.sampled_frames: raise ValueError('Decoder frame grid mismatch')
                frames=(frames[c.head_frames:c.head_frames+c.delivered_frames].clamp(0,1)*255).round().to(torch.uint8).cpu().numpy()
                from comfy_extras.nodes_audio import vae_decode_audio
                sound=vae_decode_audio(audio_vae,{'samples':a})
                rate=int(sound['sample_rate']); wave=sound['waveform']
                first=round(c.head_frames*rate/24)
                length=round(c.story_end_f*rate/24)-round(c.story_start_f*rate/24)
                wave=wave[0,:,first:first+length]
                missing=length-wave.shape[-1]
                if missing>rate/40: raise ValueError('Preview audio too short')
                if missing>0: wave=torch.nn.functional.pad(wave,(0,missing))
                wave=wave.float().cpu().numpy()
            publish_candidate(owned,job.index+1,len(job.project.plan.chunks),c.head_frames,c.story_start_f,c.story_end_f,frames,wave,rate)
        except (KeyError,ValueError,OSError,RuntimeError) as e:
            if e.__class__.__name__ in ('InterruptProcessingException','OutOfMemoryError'): raise
            logging.warning('PHOENIX candidate preview unavailable: %s',type(e).__name__)
        return io.NodeOutput(sampled)

class ProjectRender(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNGProjectRender',display_name='PHOENIX NG Render with Take Preview',category='PHOENIX',
                         inputs=[io.Custom('NG_DIRECTOR_RESULT').Input('sequence')],
                         outputs=[io.Video.Output(),io.Image.Output(),io.Audio.Output(),io.String.Output()],enable_expand=True)
    @classmethod
    def execute(cls,sequence):
        import nodes
        original=nodes.NODE_CLASS_MAPPINGS['NGProjectRender'].execute(sequence)
        if not os.environ.get('PHOENIX_NG_PREVIEW_OUTPUT') or os.environ.get('PHOENIX_NG_PREVIEW_ENABLE')!='qualification-only': return original
        graph=insert_preview(original.expand)
        from comfy_execution.validation import validate_loops
        ids=lambda name:[k for k,v in graph.items() if v.get('class_type')==name]
        validate_loops(graph,ids('CreateVideo')+ids('NGCollect'),graph.keys(),ids('StartLoop'),ids('EndLoop'))
        return io.NodeOutput(*original.args,expand=graph)

class Extension(ComfyExtension):
    async def get_node_list(self):return [TakePreview,ProjectRender]

async def comfy_entrypoint():return Extension()
