package ai.phoenix.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import ai.phoenix.mobilebind.Connection;
import ai.phoenix.mobilebind.Mobilebind;
import ai.phoenix.mobilebind.State;
import java.io.File;
import java.io.IOException;
import java.net.URI;
import java.util.UUID;
import org.json.JSONObject;

/** App-private overlay; does not start a system VPN or require another installed app. */
final class EmbeddedTailnet {
    private static EmbeddedTailnet instance;
    private final Context context;
    private final SharedPreferences settings;
    private final EmbeddedTailnetState state;
    private Connection nativeNode;
    private long retryAfter;
    private EmbeddedTailnet(Context context){
        this.context=context.getApplicationContext();
        settings=this.context.getSharedPreferences("phoenix_embedded_tailnet_settings",Context.MODE_PRIVATE);
        state=new EmbeddedTailnetState(this.context);
    }
    static synchronized EmbeddedTailnet initialize(Context context){
        if(instance==null)instance=new EmbeddedTailnet(context);
        return instance;
    }
    static synchronized EmbeddedTailnet current(){return instance;}
    boolean enabled(){return settings.getBoolean("enabled",false);}
    synchronized void enable()throws Exception{
        String name=settings.getString("nodeName",null);
        if(name==null)name="phoenix-mobile-"+UUID.randomUUID().toString().replace("-","").substring(0,12);
        if(!settings.edit().putBoolean("enabled",true).putString("nodeName",name).commit())throw new IOException(MobileLocale.text("No se pudo guardar el acceso privado"));
        retryAfter=0;ensure();
    }
    synchronized void disable()throws Exception{
        if(!settings.edit().putBoolean("enabled",false).commit())throw new IOException(MobileLocale.text("No se pudo desactivar el acceso privado"));
        if(nativeNode!=null){try{nativeNode.close();}finally{nativeNode=null;}}
    }
    private void ensure()throws Exception{
        if(!enabled())throw new IOException(MobileLocale.text("Conexión incorporada desactivada"));
        if(nativeNode!=null)return;
        long now=SystemClock.elapsedRealtime();
        if(now<retryAfter)throw new IOException(MobileLocale.text("Reconectando la red privada"));
        retryAfter=now+10000L;
        File dir=new File(context.getNoBackupFilesDir(),"phoenix-tailnet");
        if(!dir.isDirectory()&&!dir.mkdirs())throw new IOException(MobileLocale.text("No se pudo preparar el motor privado"));
        Connection candidate=null;
        try{
            go.Seq.setContext(context);
            String name=settings.getString("nodeName","");
            candidate=Mobilebind.newConnection(dir.getAbsolutePath(),name,new State(){
                @Override public byte[] read(String key)throws Exception{return state.read(key);}
                @Override public void write(String key,byte[] value)throws Exception{state.write(key,value);}
            });
            candidate.start();
            nativeNode=candidate;
        }catch(Exception|LinkageError e){
            if(candidate!=null)try{candidate.close();}catch(Exception ignored){}
            throw new IOException(MobileLocale.text("Motor privado no disponible"),e);
        }
    }
    private static boolean official(String value){
        try{URI uri=new URI(value);return "https".equals(uri.getScheme())&&"login.tailscale.com".equals(uri.getHost())&&uri.getPort()==-1&&uri.getUserInfo()==null&&uri.getFragment()==null&&uri.getRawPath().startsWith("/a/")&&uri.getRawPath().length()>3;}
        catch(Exception e){return false;}
    }
    synchronized JSONObject status()throws Exception{
        if(!enabled())return new JSONObject().put("State","Disabled");
        ensure();
        JSONObject result=new JSONObject(nativeNode.status());
        String url=result.optString("LoginURL","");
        if(!official(url))result.remove("LoginURL");
        return result;
    }
    synchronized void beginLogin()throws Exception{
        ensure();
        JSONObject before=status();
        if(!"Running".equals(before.optString("State"))&&before.optString("LoginURL","").isEmpty())nativeNode.beginLogin();
    }
    synchronized byte[] post(String peer,String pin,String path,String signature,byte[] body,long timeout,long limit)throws Exception{
        JSONObject result=status();
        if(!"Running".equals(result.optString("State"))||!EmbeddedTargetPolicy.overlay(result.optString("Address")))throw new IOException(MobileLocale.text("Red privada pendiente de conexión"));
        return nativeNode.post(peer,pin,path,signature,body,timeout,limit);
    }
}
