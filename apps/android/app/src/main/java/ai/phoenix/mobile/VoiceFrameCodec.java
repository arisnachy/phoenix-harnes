package ai.phoenix.mobile;

import java.util.Base64;

final class VoiceFrameCodec {
    private VoiceFrameCodec() {}
    static String encode(short[] samples,int count) {
        if (count <= 0 || count > 1600 || count > samples.length) throw new IllegalArgumentException("PCM frame");
        byte[] bytes = new byte[count*2];
        for(int i=0;i<count;i++) {
            bytes[i*2]=(byte)samples[i];
            bytes[i*2+1]=(byte)(samples[i] >>> 8);
        }
        return Base64.getEncoder().encodeToString(bytes);
    }
}
