package ai.phoenix.mobile;
public final class VoiceEndpointProbe {
    private static short[] tone(int amplitude){short[] result=new short[1600];for(int i=0;i<result.length;i++)result[i]=(short)(i%2==0?amplitude:-amplitude);return result;}
    public static void main(String[] args){
        VoiceEndpoint endpoint=new VoiceEndpoint();short[] silence=tone(30),speech=tone(1800);
        for(int i=0;i<100;i++)if(endpoint.accept(silence,silence.length)!=VoiceEndpoint.Decision.WAIT)throw new AssertionError("silence must not start or send");
        if(endpoint.accept(speech,speech.length)!=VoiceEndpoint.Decision.WAIT)throw new AssertionError("reject lone transient");
        if(endpoint.accept(speech,speech.length)!=VoiceEndpoint.Decision.START)throw new AssertionError("auto start");
        for(int i=0;i<10;i++)if(endpoint.accept(speech,speech.length)!=VoiceEndpoint.Decision.SPEECH)throw new AssertionError("continue speech");
        for(int i=0;i<6;i++)if(endpoint.accept(silence,silence.length)!=VoiceEndpoint.Decision.SPEECH)throw new AssertionError("preserve pause");
        if(endpoint.accept(silence,silence.length)!=VoiceEndpoint.Decision.END)throw new AssertionError("auto end at silence");
        System.out.println("Automatic voice endpoint: silence, onset and automatic completion verified");
    }
}
