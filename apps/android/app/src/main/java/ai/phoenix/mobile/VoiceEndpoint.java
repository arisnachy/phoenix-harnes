package ai.phoenix.mobile;

/** Bounded local speech endpointing for the foreground call, independent of the network. */
final class VoiceEndpoint {
    enum Decision { WAIT, START, SPEECH, END }
    private final boolean playback;
    VoiceEndpoint(){this(false);}
    VoiceEndpoint(boolean playback){this.playback=playback;}
    private double floor=100.0;
    private int onsetMs=0,silenceMs=0,elapsedMs=0,calibrationMs=0;
    private boolean started=false;
    Decision accept(short[] samples,int count){
        if(count<=0||count>samples.length)throw new IllegalArgumentException("PCM");
        int ms=Math.max(1,count*1000/16000);double sum=0;
        for(int i=0;i<count;i++){double v=samples[i];sum+=v*v;}
        double rms=Math.sqrt(sum/count);
        // Briefly measure stationary background before accepting a speech onset.
        if(!started&&calibrationMs<400){
            // A quiet first frame is sufficient to admit a sustained early onset.
            // Full-duplex playback still requires the complete echo calibration.
            if(calibrationMs==0||playback){floor=calibrationMs==0?rms:Math.min(floor,rms);calibrationMs+=ms;return Decision.WAIT;}
            calibrationMs+=ms;
            if(rms>=Math.max(340.0,floor*3.3))onsetMs+=ms;
            else{onsetMs=0;floor=Math.min(floor,rms);}
            if(onsetMs>=160){started=true;elapsedMs=onsetMs;return Decision.START;}
            return Decision.WAIT;
        }
        double threshold=Math.max(playback?900.0:340.0,floor*(playback?4.5:3.3));boolean voiced=rms>=threshold;
        if(!started){
            if(voiced)onsetMs+=ms;else{onsetMs=0;floor=Math.min(3000.0,rms<floor?floor*.75+rms*.25:floor*.96+rms*.04);}
            if(onsetMs>=(playback?250:160)){started=true;elapsedMs=onsetMs;return Decision.START;}
            return Decision.WAIT;
        }
        elapsedMs+=ms;silenceMs=voiced?0:silenceMs+ms;
        return silenceMs>=700||elapsedMs>=28500?Decision.END:Decision.SPEECH;
    }
}
