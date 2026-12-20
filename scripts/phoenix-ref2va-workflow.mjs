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
export function buildRef2vaGraph(prompt, seed, seconds=5, continuation=false) {
  if(!Number.isInteger(seconds)||seconds<5||seconds>15) throw Error('Invalid shot duration');
  if (typeof prompt!=='string' || prompt.trim().length<3 || prompt.length>2500 || prompt.includes('\0')
    || !Number.isSafeInteger(seed) || seed<0) throw new Error('Prompt or seed invalid');
  const g=structuredClone(TEMPLATE);
  g['5'].inputs.prompt=prompt.trim();
  g['5'].inputs.length=5+17*Math.ceil((seconds*24-5)/17);
  if(continuation){
    g['90']={class_type:'LoadImage',inputs:{image:'previous.png'}};
    g['5'].inputs['ref_images.ref_image_1']=['90',0];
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
