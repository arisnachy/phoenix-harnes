package ai.phoenix.mobile;

import java.util.Base64;

public final class VoiceFrameProbe {
    public static void main(String[] args) throws Exception {
        short[] data = new short[]{1,-2,32767,-32768};
        byte[] actual = Base64.getDecoder().decode(VoiceFrameCodec.encode(data,4));
        byte[] expected = new byte[]{1,0,-2,-1,-1,127,0,-128};
        if (!java.util.Arrays.equals(actual,expected)) throw new AssertionError("PCM must be little endian");
        try { VoiceFrameCodec.encode(new short[1601],1601); throw new AssertionError("oversize frame"); }
        catch (IllegalArgumentException expectedError) {}
        System.out.println("PCM16 mobile codec verified");
    }
}
