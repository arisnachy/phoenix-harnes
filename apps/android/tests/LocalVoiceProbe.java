package ai.phoenix.mobile;
import android.app.Instrumentation;
import android.os.Bundle;
import android.os.SystemClock;
import ai.onnxruntime.OrtEnvironment;

/** Signed emulator-only instrumentation, no microphone and no network by default. */
public final class LocalVoiceProbe extends Instrumentation {
    private boolean download;
    @Override public void onCreate(Bundle args){
        super.onCreate(args);
        download="yes".equals(args.getString("download"));
        start();
    }
    @Override public void onStart(){
        Bundle result=new Bundle();
        try{
            result.putString("runtime",OrtEnvironment.getEnvironment().getVersion());
            if(!LocalVoice.clean("¡Hola! 😊").equals("¡Hola!")||
               !LocalVoice.expression("Jajaja, claro.").startsWith("<laugh>")||
               !LocalVoice.expression("Uf, ahora sí.").startsWith("<sigh>")||
               !LocalVoice.expression("Bueno… ya está.").contains("<breath>"))
                throw new AssertionError("speech preparation");
            if(download)LocalVoice.install(getTargetContext());
            if(LocalVoice.installed(getTargetContext())){
                try(LocalVoice voice=new LocalVoice(getTargetContext())){
                    long start=SystemClock.elapsedRealtime();
                    byte[] wav=voice.speak("¡Hola! ¿Cómo estás?",()->false);
                    result.putInt("bytes",wav.length);
                    result.putLong("synthesisMs",SystemClock.elapsedRealtime()-start);
                    java.lang.reflect.Method play=CallAudioPlayer.class.getDeclaredMethod("play",byte[].class);
                    play.setAccessible(true);
                    play.invoke(new CallAudioPlayer(null,()->{},s->{}),(Object)wav);
                    result.putBoolean("drained",true);
                }
            }else result.putString("model","not installed");
            finish(-1,result);
        }catch(Throwable e){result.putString("failure",e.toString());finish(0,result);}
    }
}
