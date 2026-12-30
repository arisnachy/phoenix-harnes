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
            android.content.Intent intent=new android.content.Intent(getTargetContext(),MainActivity.class);
            intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
            MainActivity activity=(MainActivity)startActivitySync(intent);
            runOnMainSync(()->{
                try{
                    java.lang.reflect.Method open=MainActivity.class.getDeclaredMethod("openCallScreen");
                    open.setAccessible(true);open.invoke(activity);
                    java.lang.reflect.Method show=MainActivity.class.getDeclaredMethod("transcript",org.json.JSONArray.class);
                    show.setAccessible(true);
                    show.invoke(activity,new org.json.JSONArray()
                        .put(new org.json.JSONObject().put("role","user").put("text","Hola"))
                        .put(new org.json.JSONObject().put("role","assistant").put("text","Buenas tardes")));
                    java.lang.reflect.Field text=MainActivity.class.getDeclaredField("transcriptText");
                    text.setAccessible(true);
                    String rendered=((android.widget.TextView)text.get(activity)).getText().toString();
                    java.lang.reflect.Field screen=MainActivity.class.getDeclaredField("callScreen");
                    screen.setAccessible(true);
                    android.app.Dialog dialog=(android.app.Dialog)screen.get(activity);
                    int flags=dialog.getWindow().getAttributes().flags;
                    if(!rendered.contains("Hola")||!rendered.contains("Buenas tardes")||!dialog.isShowing()||
                        (flags&android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)==0)
                        throw new IllegalStateException("Call UI mismatch");
                    result.putBoolean("transcriptAndKeepAwake",true);
                    dialog.cancel();
                }catch(Exception e){result.putString("uiError",e.toString());}
                finally{activity.finish();}
            });
            finish(result.containsKey("uiError")?0:-1,result);
        }catch(Throwable e){result.putString("failure",e.toString());finish(0,result);}
    }
}
