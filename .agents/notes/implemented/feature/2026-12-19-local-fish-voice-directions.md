# Local Fish S2 voice directions

The Fish S2 adapter keeps speech direction separate from visible chat text. The speech tool offers one documented cue per phrase, rejects arbitrary cue markup, and routes explicit expressions only to Fish. Spanish speech can opt into an installed private Fish profile, without changing the model used for chat or enabling cloud speech. The verified voice-matched laugh is played as its own audio event; the remaining phrase is synthesized normally. Other expression labels are supported as input controls, not guarantees of perceptual quality.

Providers verify their local assets before playback. Model files, speaker reference, generated laugh and profile stay outside the repository. The release must not default to the desktop user's voice. Acceptance includes a real Windows synthesis with the pinned assets, an explicit no-provider rejection for an expression, and a normal chat staying text-only unless it makes a speech request.
