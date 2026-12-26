export const H3_SINGULARITY_PROFILE = 'singularity-v3-turbofusion8';
export const H3_ORIGINAL_PROFILE = 'original-anyflow4';
export const H3_ORIGINAL_CHECKPOINT = 'minimax_h3_ref2va_pruned_int8_convrot.safetensors';
export const H3_SINGULARITY_CHECKPOINT = 'Minimax-h3_SingularityV3_x_10ErosMaxRaw_ref2va_TurboFusion8s_pruned_int8_convrot.safetensors';
export const H3_DESKTOP_CHECKPOINT = 'minimax_h3_hybrid_fl2va_ref2va_b30-49-int8.safetensors';
const TEMPLATE = {
  "1": {
    "class_type": "UNETLoader",
    "inputs": {
      "unet_name": H3_DESKTOP_CHECKPOINT,
      "weight_dtype": "default"
    }
  },
  "2": {
    "class_type": "CLIPLoader",
    "inputs": {
      "clip_name": "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
      "type": "minimax",
      "device": "default"
    }
  },
  "3": {
    "class_type": "VAELoader",
    "inputs": {
      "vae_name": "minimax_h3_video_vae_int8_convrot.safetensors"
    }
  },
  "4": {
    "class_type": "VAELoader",
    "inputs": {
      "vae_name": "minimax_h3_audio_vae_fp32.safetensors"
    }
  },
  "5": {
    "class_type": "MiniMaxH3ReferenceToVideo",
    "inputs": {
      "clip": [
        "2",
        0
      ],
      "vae": [
        "3",
        0
      ],
      "audio_vae": [
        "4",
        0
      ],
      "prompt": "",
      "width": 864,
      "height": 480,
      "length": 124,
      "ref_image_size": "match",
      "ref_images.ref_image_0": [
        "16",
        0
      ]
    }
  },
  "6": {
    "class_type": "ConditioningZeroOut",
    "inputs": {
      "conditioning": [
        "5",
        0
      ]
    }
  },
  "7": {
    "class_type": "MiniMaxH3SigmaShift",
    "inputs": {
      "model": [
        "1",
        0
      ],
      "shift_video": 12.0,
      "shift_audio": 3.0
    }
  },
  "8": {
    "class_type": "AnyFlow2LoraLoader",
    "inputs": {
      "model": [
        "7",
        0
      ],
      "lora_name": "AnyFlow2-H3-Ref2VA-33B-4step.pt",
      "strength": 1.0
    }
  },
  "9": {
    "class_type": "AnyFlow2Sigmas",
    "inputs": {
      "steps": 4,
      "mode": "ref2va"
    }
  },
  "10": {
    "class_type": "KSamplerSelect",
    "inputs": {
      "sampler_name": "euler"
    }
  },
  "11": {
    "class_type": "SamplerCustom",
    "inputs": {
      "model": [
        "20",
        0
      ],
      "positive": [
        "5",
        0
      ],
      "negative": [
        "6",
        0
      ],
      "sampler": [
        "10",
        0
      ],
      "sigmas": [
        "9",
        0
      ],
      "latent_image": [
        "5",
        1
      ],
      "add_noise": true,
      "noise_seed": 306024,
      "cfg": 1.0
    }
  },
  "12": {
    "class_type": "VAEDecode",
    "inputs": {
      "samples": [
        "11",
        0
      ],
      "vae": [
        "21",
        0
      ]
    }
  },
  "13": {
    "class_type": "VAEDecodeAudio",
    "inputs": {
      "samples": [
        "11",
        0
      ],
      "vae": [
        "4",
        0
      ]
    }
  },
  "14": {
    "class_type": "CreateVideo",
    "inputs": {
      "images": [
        "12",
        0
      ],
      "audio": [
        "13",
        0
      ],
      "fps": 24.0
    }
  },
  "15": {
    "class_type": "SaveVideo",
    "inputs": {
      "video": [
        "14",
        0
      ],
      "filename_prefix": "phoenix-ref2va",
      "format": "mp4",
      "codec": "h264"
    }
  },
  "16": {
    "class_type": "LoadImage",
    "inputs": {
      "image": "reference.png"
    }
  },
  "20": {
    "class_type": "MiniMaxH3SparkAttentionSM86",
    "inputs": {
      "model": [
        "8",
        0
      ],
      "mode": "speed",
      "steps": 4,
      "topk_mode": "topk_ratio",
      "topk_ratio": 0.2,
      "sparse_scope": "joint-video",
      "strict": true,
      "warmup_mode": "warmup_ratio",
      "warmup_ratio": 0.0,
      "warmup_steps": 0,
      "topk_blocks": 228,
      "dense_layers": 0,
      "min_tokens": 12288
    }
  },
  "21": {
    "class_type": "VAELoader",
    "inputs": {
      "vae_name": "minimax_h3_sol_vae_int8_convrot.safetensors"
    }
  }
};
const shotFrames = seconds => 5 + 17 * Math.ceil((seconds * 24 - 5) / 17);

export function prepareRef2vaWav(input, seconds) {
  if (!Number.isInteger(seconds) || seconds < 5 || seconds > 15) throw Error('Toma WAV de 5 a 15 segundos.');
  if (!Buffer.isBuffer(input) || input.length < 44 || input.length > 3_200_000
    || input.toString('ascii', 0, 4) !== 'RIFF' || input.toString('ascii', 8, 12) !== 'WAVE'
    || input.readUInt32LE(4) !== input.length - 8) throw Error('Se requiere un WAV PCM válido.');
  let format, data;
  for (let p = 12; p + 8 <= input.length;) {
    const size = input.readUInt32LE(p + 4);
    const start = p + 8;
    if (start + size + (size % 2) > input.length) throw Error('WAV incompleto.');
    const chunk = input.toString('ascii', p, p + 4);
    if (chunk === 'fmt ' && !format) format = input.subarray(start, start + size);
    if (chunk === 'data' && !data) data = input.subarray(start, start + size);
    p = start + size + (size % 2);
  }
  if (!format || format.length < 16 || format.readUInt16LE(0) !== 1 || format.readUInt16LE(14) !== 16 || !data?.length) {
    throw Error('Usa un WAV PCM de 16 bits.');
  }
  const channels = format.readUInt16LE(2), rate = format.readUInt32LE(4);
  const stride = channels * 2;
  if ((channels !== 1 && channels !== 2) || rate < 8000 || rate > 48000
    || format.readUInt16LE(12) !== stride || data.length % stride !== 0) throw Error('Formato PCM WAV incompatible.');
  const speechLimit = seconds * rate * stride;
  if (data.length > speechLimit && data.subarray(speechLimit).some(sample => sample !== 0)) {
    throw Error('El WAV dura más que la toma; no se cortará la voz.');
  }
  const size = Math.round(shotFrames(seconds) * rate / 24) * stride;
  const output = Buffer.alloc(44 + size);
  output.write('RIFF'); output.writeUInt32LE(output.length - 8, 4); output.write('WAVEfmt ', 8);
  output.writeUInt32LE(16, 16); format.copy(output, 20, 0, 16);
  output.writeUInt32LE(rate * stride, 28);
  output.write('data', 36); output.writeUInt32LE(size, 40);
  data.copy(output, 44, 0, Math.min(data.length, speechLimit));
  return output;
}

export function buildRef2vaGraph(prompt, seed, seconds=5, continuation=false, guide=false, namedRefs=0, resolution='480p', profile='hybrid-anyflow4', promptBudget='legacy') {
  if (profile !== 'hybrid-anyflow4' && profile !== H3_SINGULARITY_PROFILE && profile !== H3_ORIGINAL_PROFILE) throw Error('Unknown H3 profile');
  const singularity = profile === H3_SINGULARITY_PROFILE;
  const original = profile === H3_ORIGINAL_PROFILE;
  if (original && (seconds > 6 || resolution !== '480p')) throw Error('Original AnyFlow2 Desktop pilot supports up to six seconds per 480p shot');
  if (singularity && (seconds > 6 || resolution !== '480p')) throw Error('Singularity profile supports up to six seconds per 480p shot on RTX 3060');
  if(!Number.isInteger(seconds)||seconds<5||seconds>15) throw Error('Invalid shot duration');
  // The director emits an English six-section shot contract, not a legacy short prompt.
  if (promptBudget !== 'legacy' && (promptBudget !== 'niko-structured' || (!singularity && !original))) throw Error('Invalid prompt budget');
  const promptLimit = promptBudget === 'niko-structured' ? 8192 : 2500;
  if (typeof prompt==='string' && prompt.length>promptLimit) throw Error('Prompt exceeds '+promptLimit+' characters');
  if (typeof prompt!=='string' || prompt.trim().length<3 || prompt.includes('\0')
    || !Number.isSafeInteger(seed) || seed<0) throw new Error('Prompt or seed invalid');
  const g=structuredClone(TEMPLATE);
  if (resolution === '768p') {
    g['5'].inputs.width = 1344;
    g['5'].inputs.height = 768;
  } else if (resolution !== '480p') throw Error('Invalid H3 resolution');
  g['5'].inputs.prompt=prompt.trim();
  g['5'].inputs.length=shotFrames(seconds);
  if (original) g['1'].inputs.unet_name = H3_ORIGINAL_CHECKPOINT;
  if (singularity) {
    g['1'].inputs.unet_name = H3_SINGULARITY_CHECKPOINT;
    delete g['8'];
    g['9'] = { class_type: 'BasicScheduler', inputs: { model: ['7', 0], scheduler: 'simple', steps: 8, denoise: 1 } };
    g['20'].inputs.model = ['7', 0];
    g['20'].inputs.steps = 8;
  }
  if (continuation && singularity) {
    g['90'] = { class_type: 'LoadVideo', inputs: { file: 'previous.mp4' } };
    g['95'] = { class_type: 'GetVideoComponents', inputs: { video: ['90', 0] } };
    g['5'].inputs['ref_videos.ref_video_0'] = ['95', 0];
  } else if(continuation){
    g['90']={class_type:'LoadImage',inputs:{image:'previous.png'}};
    g['5'].inputs['ref_images.ref_image_1']=['90',0];
  }
  if (!Number.isInteger(namedRefs) || namedRefs < 0 || namedRefs > 2) throw Error('Invalid character references');
  for (let i = 0; i < namedRefs; i++) {
    const node = String(93 + i);
    g[node] = { class_type: 'LoadImage', inputs: { image: 'character-ref-' + i + '.png' } };
    g['5'].inputs['ref_images.ref_image_' + (1 + Number(continuation && !singularity) + i)] = [node, 0];
  }
  if ((continuation && !singularity) || guide) {
    g['92'] = { class_type: 'MiniMaxH3AddGuide', inputs: {
      positive: ['5', 0], latent: ['5', 1], frame_idx: 0,
      ...(continuation && !singularity ? { vae: ['3', 0], image: ['90', 0] } : {}),
      ...(guide ? { audio_vae: ['4', 0], audio: ['91', 0] } : {}),
    } };
    g['11'].inputs.positive = ['92', 0];
  }
  if (guide) {
    g['91'] = { class_type: 'LoadAudio', inputs: { audio: 'guide.wav' } };
    g['14'].inputs.audio = ['91', 0];
    delete g['13'];
  }
  g['11'].inputs.noise_seed=seed;
  return g;
}
export function ref2vaOutput(job) {
  const out=job?.outputs?.['15'];
  const file=[...(out?.images??[]),...(out?.videos??[])].find(f=>f?.type==='output' && f.subfolder==='' &&
    typeof f.filename==='string' && /^phoenix-ref2va_[0-9]{5,}_.mp4$/u.test(f.filename));
  if(!file) throw new Error('Expected local Ref2VA MP4 not found.');
  return file.filename;
}
