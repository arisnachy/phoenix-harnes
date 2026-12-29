package ai.phoenix.mobile;
import android.app.Instrumentation;
import android.os.Bundle;
import android.os.SystemClock;
import java.io.*;
import java.lang.reflect.Method;
public class AudioProbe extends Instrumentation{
 @Override public void onCreate(Bundle args){super.onCreate(args);start();}
 @Override public void onStart(){Bundle result=new Bundle();try{
    ByteArrayOutputStream out=new ByteArrayOutputStream();try(InputStream is=getContext().getAssets().open("reply.wav")){byte[] b=new byte[4096];int n;while((n=is.read(b))>0)out.write(b,0,n);}
    CallAudioPlayer player=new CallAudioPlayer(null,()->{},status->{});Method m=CallAudioPlayer.class.getDeclaredMethod("play",byte[].class);m.setAccessible(true);long start=SystemClock.elapsedRealtime();m.invoke(player,(Object)out.toByteArray());result.putString("stream","Native AudioTrack drained successfully: "+out.size()+" bytes, "+(SystemClock.elapsedRealtime()-start)+" ms");finish(-1,result);
 }catch(Throwable ex){result.putString("stream","FAIL: "+ex.toString()+" cause="+ex.getCause());finish(0,result);}}
}