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
    private int pauseBudgetMs=1200;
    Decision accept(short[] samples,int count){
        if(count<=0||count>samples.length)throw new IllegalArgumentException("PCM");
        int ms=Math.max(1,count*1000/16000);double sum=0;
        for(int i=0;i<count;i++){double v=samples[i];sum+=v*v;}
        double rms=Math.sqrt(sum/count);
        // Reject DC, low-frequency rumble and high-frequency hiss before onset.
        // Count crossings with hysteresis so small background fluctuations do not count.
        int crossings=0,side=0;
        double band=rms*.22;
        for(int i=0;i<count;i++){
            int next=samples[i]>band?1:samples[i]<-band?-1:side;
            if(side!=0&&next!=side)crossings++;
            side=next;
        }
        boolean speechBand=crossings*1000>=ms*110&&crossings*1000<=ms*5100;
        // Briefly measure stationary background before accepting a speech onset.
        if(!started&&calibrationMs<400){
            // A quiet first frame is sufficient to admit a sustained early onset.
            // Full-duplex playback still requires the complete echo calibration.
            if(calibrationMs==0||playback){floor=calibrationMs==0?rms:Math.min(floor,rms);calibrationMs+=ms;return Decision.WAIT;}
            calibrationMs+=ms;
            if(speechBand&&rms>=Math.max(340.0,floor*3.3))onsetMs+=ms;
            else{onsetMs=0;floor=Math.min(floor,rms);}
            if(onsetMs>=160){started=true;elapsedMs=onsetMs;return Decision.START;}
            return Decision.WAIT;
        }
        double threshold=Math.max(playback?900.0:340.0,floor*(playback?4.5:3.3));boolean voiced=speechBand&&rms>=threshold;
        if(!started){
            if(voiced)onsetMs+=ms;else{onsetMs=0;if(rms<threshold)floor=Math.min(3000.0,rms<floor?floor*.75+rms*.25:floor*.96+rms*.04);}
            if(onsetMs>=(playback?250:160)){started=true;elapsedMs=onsetMs;return Decision.START;}
            return Decision.WAIT;
        }
        elapsedMs+=ms;
        // A mid-sentence hesitation is not an end of turn. If the speaker
        // resumes after a real pause, extend this turn's bounded grace period.
        if(voiced){if(silenceMs>=500)pauseBudgetMs=1400;silenceMs=0;}
        else silenceMs+=ms;
        return silenceMs>=pauseBudgetMs||elapsedMs>=28500?Decision.END:Decision.SPEECH;
    }
}
