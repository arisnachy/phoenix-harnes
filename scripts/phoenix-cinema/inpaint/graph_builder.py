"""Offline graph builder; writes no files by itself, submits no graph."""
def graph(length,phrase,seed):
    if type(length)!=int or not 5<=length<=124 or length%17!=5: raise ValueError('invalid H3 length')
    if not isinstance(phrase,str) or not 1<=len(phrase)<=1500 or '\0' in phrase or type(seed)!=int or seed<0: raise ValueError('invalid prompt/seed')
    node=lambda n,**k:{'class_type':n,'inputs':k}
    return {
      '1':node('UNETLoader',unet_name='Minimax-h3_SingularityV3_x_10ErosMaxRaw_ref2va_TurboFusion8s_pruned_int8_convrot.safetensors',weight_dtype='default'),
      '2':node('CLIPLoader',clip_name='qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',type='minimax',device='default'),
      '3':node('VAELoader',vae_name='minimax_h3_video_vae_int8_convrot.safetensors'),
      '4':node('VAELoader',vae_name='minimax_h3_audio_vae_fp32.safetensors'),
      '5':node('LoadVideo',file='plate.mp4'),
      '6':node('GetVideoComponents',video=['5',0]),
      '7':node('LoadVideo',file='latent_mask.mp4'),
      '8':node('GetVideoComponents',video=['7',0]),
      '9':node('LoadAudio',audio='source-context.wav'),
      '10':node('LoadImage',image='reference.png'),
      '11':node('MiniMaxH3ReferenceToVideo',clip=['2',0],vae=['3',0],audio_vae=['4',0],prompt=phrase,width=864,height=480,length=length,ref_image_size='match',**{'ref_images.ref_image_0':['10',0]}),
      '12':node('ConditioningZeroOut',conditioning=['11',0]),
      '13':node('PhoenixH3LocalizedInpaintLatent',vae=['3',0],audio_vae=['4',0],plate=['6',0],mask_frames=['8',0],source_audio=['9',0]),
      '14':node('MiniMaxH3SigmaShift',model=['1',0],shift_video=12.,shift_audio=3.),
      '15':node('BasicScheduler',model=['14',0],scheduler='simple',steps=8,denoise=1.),
      '16':node('KSamplerSelect',sampler_name='euler'),
      '17':node('SamplerCustom',model=['14',0],positive=['11',0],negative=['12',0],sampler=['16',0],sigmas=['15',0],latent_image=['13',0],add_noise=True,noise_seed=seed,cfg=1.),
      '18':node('VAEDecode',samples=['17',0],vae=['3',0]),
      '19':node('CreateVideo',images=['18',0],fps=24.),
      '20':node('SaveVideo',video=['19',0],filename_prefix='localized-edit-unreviewed',format='mp4',codec='h264')
    }
