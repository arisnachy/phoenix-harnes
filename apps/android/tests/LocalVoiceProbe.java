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
                    java.lang.reflect.Field screen=MainActivity.class.getDeclaredField("callScreen");
                    screen.setAccessible(true);
                    android.app.Dialog dialog=(android.app.Dialog)screen.get(activity);
                    java.lang.reflect.Field bar=MainActivity.class.getDeclaredField("callBar");
                    bar.setAccessible(true);
                    android.widget.LinearLayout controls=(android.widget.LinearLayout)bar.get(activity);
                    java.lang.reflect.Method select=MainActivity.class.getDeclaredMethod("selectCallView",boolean.class,boolean.class);
                    select.setAccessible(true);select.invoke(activity,false,false);
                    android.widget.Chronometer clock=(android.widget.Chronometer)controls.getChildAt(0);
                    long base=clock.getBase();
                    int flag=android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON;
                    for(int i=0;i<4;i++){
                        controls.getChildAt(1).performClick();
                        if(dialog.isShowing()||!controls.isAttachedToWindow()||
                            (activity.getWindow().getAttributes().flags&flag)==0)
                            throw new IllegalStateException("chat controls missing");
                        controls.getChildAt(1).performClick();
                        if(!dialog.isShowing()||screen.get(activity)!=dialog||clock.getBase()!=base||
                            (dialog.getWindow().getAttributes().flags&flag)==0)
                            throw new IllegalStateException("call restarted");
                    }
                    controls.getChildAt(1).performClick();
                    java.lang.reflect.Method end=MainActivity.class.getDeclaredMethod("endCall");
                    end.setAccessible(true);end.invoke(activity);
                    if((activity.getWindow().getAttributes().flags&flag)!=0)throw new IllegalStateException("wake flag leaked");
                    open.invoke(activity);
                    if(((android.app.Dialog)screen.get(activity)).isShowing())throw new IllegalStateException("chat preference lost");
                    select.invoke(activity,false,true);end.invoke(activity);
                    result.putBoolean("switchAndRemember",true);
                }catch(Exception e){result.putString("uiError",e.toString());}
                finally{activity.finish();}
            });
            finish(result.containsKey("uiError")?0:-1,result);
        }catch(Throwable e){result.putString("failure",e.toString());finish(0,result);}
    }
}
