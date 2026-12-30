package ai.phoenix.mobile;
public final class VoiceEndpointProbe {
    private static short[] tone(int amplitude){short[] result=new short[1600];for(int i=0;i<result.length;i++)result[i]=(short)(Math.sin(2*Math.PI*185*i/16000)*amplitude*1.4);return result;}
    public static void main(String[] args){
        VoiceEndpoint background=new VoiceEndpoint();
        short[] hiss=new short[1600],hum=new short[1600];
        java.util.Random rng=new java.util.Random(71);
        for(int i=0;i<1600;i++){
            hiss[i]=(short)(rng.nextInt(9000)-4500);
            hum[i]=(short)(3000*Math.sin(2*Math.PI*34*i/16000));
        }
        for(int i=0;i<5;i++)background.accept(tone(30),1600);
        for(int i=0;i<30;i++)if(background.accept(i<15?hiss:hum,1600)!=VoiceEndpoint.Decision.WAIT)
            throw new AssertionError("noise triggered speech");
        VoiceEndpoint duplex=new VoiceEndpoint(true);
        for(int i=0;i<4;i++)duplex.accept(tone(100),1600);
        for(int i=0;i<10;i++)if(duplex.accept(tone(500),1600)!=VoiceEndpoint.Decision.WAIT)throw new AssertionError("residual noise");
        for(int i=0;i<2;i++)if(duplex.accept(tone(3000),1600)!=VoiceEndpoint.Decision.WAIT)throw new AssertionError("short spike");
        if(duplex.accept(tone(3000),1600)!=VoiceEndpoint.Decision.START)throw new AssertionError("missed interruption");
        VoiceEndpoint noisy=new VoiceEndpoint();short[] fan=tone(600),loudSpeech=tone(3200);
        for(int i=0;i<20;i++)if(noisy.accept(fan,fan.length)!=VoiceEndpoint.Decision.WAIT)throw new AssertionError("steady ambient noise must not start a turn");
        if(noisy.accept(loudSpeech,loudSpeech.length)!=VoiceEndpoint.Decision.WAIT||noisy.accept(loudSpeech,loudSpeech.length)!=VoiceEndpoint.Decision.START)throw new AssertionError("voice above ambient floor must still start");
        VoiceEndpoint immediate=new VoiceEndpoint();
        if(immediate.accept(tone(40),1600)!=VoiceEndpoint.Decision.WAIT)throw new AssertionError("initial silence");
        if(immediate.accept(tone(1800),1600)!=VoiceEndpoint.Decision.WAIT||immediate.accept(tone(1800),1600)!=VoiceEndpoint.Decision.START)
            throw new AssertionError("speech during calibration must not be lost");
        VoiceEndpoint endpoint=new VoiceEndpoint();short[] silence=tone(30),speech=tone(1800);
        for(int i=0;i<100;i++)if(endpoint.accept(silence,silence.length)!=VoiceEndpoint.Decision.WAIT)throw new AssertionError("silence must not start or send");
        if(endpoint.accept(speech,speech.length)!=VoiceEndpoint.Decision.WAIT)throw new AssertionError("reject lone transient");
        if(endpoint.accept(speech,speech.length)!=VoiceEndpoint.Decision.START)throw new AssertionError("auto start");
        for(int i=0;i<10;i++)if(endpoint.accept(speech,speech.length)!=VoiceEndpoint.Decision.SPEECH)throw new AssertionError("continue speech");
        for(int i=0;i<6;i++)if(endpoint.accept(silence,silence.length)!=VoiceEndpoint.Decision.SPEECH)throw new AssertionError("preserve pause");
        // A hesitant speaker may stop for a full second, then continue the same sentence.
        for(int i=0;i<5;i++)if(endpoint.accept(silence,silence.length)!=VoiceEndpoint.Decision.SPEECH)throw new AssertionError("one-second hesitation must not truncate the sentence");
        if(endpoint.accept(speech,speech.length)!=VoiceEndpoint.Decision.SPEECH)throw new AssertionError("speech after hesitation must stay in the same turn");
        for(int i=0;i<13;i++)if(endpoint.accept(silence,silence.length)!=VoiceEndpoint.Decision.SPEECH)throw new AssertionError("adapt to observed hesitation");
        if(endpoint.accept(silence,silence.length)!=VoiceEndpoint.Decision.END)throw new AssertionError("bounded auto end after hesitant speech");
        System.out.println("Automatic voice endpoint: silence, onset and automatic completion verified");
    }
}
